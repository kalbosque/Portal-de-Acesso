import asyncio
import json
import re
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from jinja2 import ChoiceLoader, DictLoader, Environment, FileSystemLoader
from sqlmodel import Session, SQLModel, create_engine, select

import main
from main import (
    _calcular_percentuais_verticalizados,
    _conteudo_para_verticalizar,
    _materias_analista_sistemas_rondonia,
    _normalizar_conteudo_verticalizado,
    _study_user_is_online,
    EstudoConcurso,
    EstudoEditalVerticalizado,
    EstudoPlano,
    EstudoSessao,
)


class EstudosAdminPresenceTests(unittest.TestCase):
    def test_normalizes_naive_utc_last_seen_and_allows_small_heartbeat_delays(self):
        now = datetime(2026, 12, 16, 16, 0, tzinfo=timezone.utc)

        self.assertTrue(_study_user_is_online(now.replace(tzinfo=None), now))
        self.assertTrue(_study_user_is_online(now - timedelta(minutes=2), now))
        self.assertFalse(_study_user_is_online(now - timedelta(minutes=4), now))
        self.assertFalse(_study_user_is_online(None, now))

    def test_presence_poll_refreshes_authenticated_student_before_listing(self):
        student = SimpleNamespace(
            id=42,
            role="estudante",
            status_conta="ativo",
            last_seen=datetime.now(timezone.utc),
        )
        session = MagicMock()
        session.exec.return_value.all.return_value = [student]
        session_context = MagicMock()
        session_context.__enter__.return_value = session

        with (
            patch.object(main, "_get_study_admin_user", return_value=student),
            patch.object(main, "Session", return_value=session_context),
        ):
            result = asyncio.run(main.estudos_admin_status(SimpleNamespace()))

        self.assertEqual(result, {"success": True, "online_ids": [42]})
        self.assertIn("UPDATE usuarios SET last_seen", str(session.execute.call_args.args[0]))
        self.assertEqual(session.execute.call_args.args[1]["user_id"], 42)


class EstudosRaioXFeatureTests(unittest.TestCase):
    def test_extracts_the_complete_rondonia_analyst_subject_list(self):
        edital_text = """
        LÍNGUA PORTUGUESA
        HISTÓRIA E GEOGRAFIA DE RONDÔNIA
        CONHECIMENTOS TRANSVERSAIS
        CONHECIMENTOS ESPECÍFICOS - ANALISTA JUDICIÁRIO - ANALISTA DE SISTEMAS
        Administração Pública, Ética e Administração aparecem nos tópicos do conteúdo.
        """

        materias = _materias_analista_sistemas_rondonia(
            "Analista Judiciário - Analista de Sistemas",
            edital_text,
        )

        self.assertEqual(
            materias["gerais"],
            [
                "Língua Portuguesa",
                "História e Geografia de Rondônia",
                "Conhecimentos Transversais",
            ],
        )
        self.assertEqual(
            materias["especificas"],
            ["Conhecimentos Específicos - Analista Judiciário - Analista de Sistemas"],
        )
        self.assertEqual(materias["todas"], materias["gerais"] + materias["especificas"])
        self.assertEqual(len(materias["topicos"]["Língua Portuguesa"]), 6)
        self.assertEqual(len(materias["topicos"]["História e Geografia de Rondônia"]), 3)
        self.assertEqual(len(materias["topicos"]["Conhecimentos Transversais"]), 6)
        topicos_especificos = materias["topicos"][materias["especificas"][0]]
        self.assertEqual(len(topicos_especificos), 16)
        self.assertIn("norma culta", materias["topicos"]["Língua Portuguesa"][-1])
        self.assertIn("PDPJ-Br", topicos_especificos[13])

    def test_does_not_apply_to_a_different_cargo(self):
        edital_text = """
        LÍNGUA PORTUGUESA
        HISTÓRIA E GEOGRAFIA DE RONDÔNIA
        CONHECIMENTOS TRANSVERSAIS
        CONHECIMENTOS ESPECÍFICOS
        """

        self.assertIsNone(
            _materias_analista_sistemas_rondonia(
                "Técnico Judiciário",
                edital_text,
            )
        )

    def test_verticalizes_all_topics_for_the_rondonia_analyst(self):
        edital_text = """
        LÍNGUA PORTUGUESA
        HISTÓRIA E GEOGRAFIA DE RONDÔNIA
        CONHECIMENTOS TRANSVERSAIS
        CONHECIMENTOS ESPECÍFICOS - ANALISTA JUDICIÁRIO - ANALISTA DE SISTEMAS
        """

        conteudo = _conteudo_para_verticalizar(
            edital_text,
            "Analista Judiciário - Analista de Sistemas",
        )

        self.assertEqual(len(conteudo), 4)
        self.assertEqual([len(materia["topicos"]) for materia in conteudo], [6, 3, 6, 16])
        self.assertEqual(conteudo[0]["pagina"], "42")
        self.assertEqual(conteudo[-1]["pagina"], "44–46")

    def test_preserves_matching_topic_status_and_rejects_invalid_status(self):
        existente = _normalizar_conteudo_verticalizado([
            {
                "materia": "Língua Portuguesa",
                "topicos": [
                    {"texto": "Regras de acentuação", "status": "concluido"},
                    {"texto": "Crase", "status": "revisar"},
                ],
            }
        ])

        atualizada = _normalizar_conteudo_verticalizado([
            {
                "materia": "Lingua Portuguesa",
                "topicos": [
                    {"texto": "Regras de acentuação", "status": "apagado"},
                    {"texto": "Crase"},
                    {"texto": "Concordância"},
                ],
            }
        ], existente)

        self.assertEqual(
            [topico["status"] for topico in atualizada[0]["topicos"]],
            ["concluido", "revisar", "nao_iniciado"],
        )

    def test_verticalized_topic_identity_survives_topic_text_edits(self):
        existente = _normalizar_conteudo_verticalizado([
            {
                "materia": "Língua Portuguesa",
                "topicos": [{"texto": "Acentuação", "status": "concluido"}],
            }
        ])
        id_topico = existente[0]["topicos"][0]["id"]

        atualizada = _normalizar_conteudo_verticalizado([
            {
                "materia": "Lingua Portuguesa",
                "topicos": [{"id": id_topico, "texto": "Acentuação gráfica"}],
            }
        ], existente)

        self.assertEqual(atualizada[0]["topicos"][0]["id"], id_topico)
        self.assertEqual(atualizada[0]["topicos"][0]["status"], "concluido")

    def test_calculates_question_accuracy_by_subject_and_topic(self):
        conteudo = _normalizar_conteudo_verticalizado([
            {
                "materia": "Língua Portuguesa",
                "topicos": [
                    {"texto": "Acentuação"},
                    {"texto": "Pontuação"},
                ],
            }
        ])
        id_acentuacao, id_pontuacao = [
            topico["id"] for topico in conteudo[0]["topicos"]
        ]
        registros = [
            SimpleNamespace(
                assunto="Língua Portuguesa",
                quantidade_questoes=20,
                total_acertos=15,
                topico_id=None,
            ),
            SimpleNamespace(
                assunto="Lingua Portuguesa",
                quantidade_questoes=10,
                total_acertos=8,
                topico_id=id_acentuacao,
            ),
            SimpleNamespace(
                assunto="Língua Portuguesa",
                quantidade_questoes=0,
                total_acertos=0,
                topico_id=id_pontuacao,
            ),
        ]

        resultado = _calcular_percentuais_verticalizados(conteudo, registros)

        self.assertEqual(resultado[0]["percentual_acertos"], 76.7)
        self.assertEqual(resultado[0]["topicos"][0]["percentual_acertos"], 80.0)
        self.assertIsNone(resultado[0]["topicos"][1]["percentual_acertos"])

    def test_extracts_unlisted_subjects_from_common_edital_layouts(self):
        edital_text = """
        CONTEÚDO PROGRAMÁTICO
        CONHECIMENTOS GERAIS
        1. LÍNGUA PORTUGUESA
        1.1. Leitura e interpretação de textos.
        1.2. Ortografia oficial.
        2) Tecnologia da Informação
        2.1. Hardware e software.
        2.2. Segurança da informação.
        CONHECIMENTOS ESPECÍFICOS
        CARGO: ANALISTA DE REDES
        REDES DE COMPUTADORES
        1. Modelos OSI e TCP/IP.
        2. Roteamento e comutação.
        Disciplina: Gestão de Pessoas
        a) Gestão estratégica.
        b) Clima organizacional.
        """

        conteudo = _conteudo_para_verticalizar(edital_text, "Analista de Redes")

        self.assertEqual(
            [materia["materia"] for materia in conteudo],
            [
                "Língua Portuguesa",
                "Tecnologia da Informação",
                "REDES DE COMPUTADORES",
                "Gestão de Pessoas",
            ],
        )
        self.assertEqual([len(materia["topicos"]) for materia in conteudo], [2, 2, 2, 2])
        self.assertEqual(conteudo[0]["topicos"][0]["texto"], "Leitura e interpretação de textos")
        self.assertEqual(conteudo[3]["topicos"][1]["texto"], "Clima organizacional")

    def test_reads_only_the_programmatic_section_for_the_selected_cargo(self):
        cargo = "Técnico Judiciário - Área Apoio Especializado - Especialidade Tecnologia da Informação"
        edital_text = f"""
        1.8 O conteúdo programático consta do Anexo III deste edital.
        Remuneração inicial para Analista Judiciário.
        ANEXO III
        CONTEÚDO PROGRAMÁTICO
        CONHECIMENTOS GERAIS
        (PARA TODOS OS CARGOS/ÁREAS/ESPECIALIDADES)

        Língua Portuguesa
        Domínio da ortografia oficial. Emprego da acentuação gráfica.

        Matemática e Raciocínio-Lógico
        Números inteiros e racionais; frações e operações com frações.

        Legislação
        Lei nº 8.112/1990 e alterações. Processo administrativo disciplinar.
        Dos Direitos e Vantagens: Do Vencimento e da Remuneração, Das Vantagens, Das Férias, Das Licenças e Dos Afastamentos; Do Regime Disciplinar: Dos Deveres, Das Proibições, Da Acumulação, Das Responsabilidades e Das Penalidades.

        CONHECIMENTOS ESPECÍFICOS - NÍVEL TÉCNICO
        TÉCNICO JUDICIÁRIO - ÁREA APOIO ESPECIALIZADO - ESPECIALIDADE TECNOLOGIA DA INFORMAÇÃO
        Fundamentos de Computação: componentes de hardware e software.
        Redes de computadores: protocolos TCP/IP; endereçamento IPv4 e IPv6.

        ANEXO IV
        CRONOGRAMA DE PROVAS
        """

        paginas = [
            "1.8 O conteúdo programático consta do Anexo III deste edital.",
            "Prova discursiva sobre tema de interesse geral.",
            edital_text,
            "ANEXO IV\nCRONOGRAMA DE PROVAS",
        ]
        conteudo = _conteudo_para_verticalizar(edital_text, cargo, paginas)
        por_materia = {materia["materia"]: materia["topicos"] for materia in conteudo}
        textos = [
            topico["texto"]
            for materia in conteudo
            for topico in materia["topicos"]
        ]

        self.assertEqual(
            list(por_materia)[:3],
            [
                "Língua Portuguesa",
                "Matemática e Raciocínio-Lógico",
                "Legislação",
            ],
        )
        self.assertEqual(len(por_materia), 4)
        self.assertTrue(all(materia["pagina"] == 3 for materia in conteudo))
        self.assertTrue(any(
            materia.startswith("Conhecimentos Específicos - TÉCNICO JUDICIÁRIO")
            for materia in por_materia
        ))
        self.assertIn("Emprego da acentuação gráfica", textos)
        self.assertTrue(any("IPv4 e IPv6" in texto for texto in textos))
        self.assertFalse(any("Remuneração inicial" in texto for texto in textos))
        self.assertFalse(any("CRONOGRAMA" in texto for texto in textos))
        self.assertTrue(all(len(texto) <= 2000 for texto in textos))

    def test_preserves_intro_text_and_does_not_treat_nested_numbers_as_subjects(self):
        edital_text = """
        CARGO: ANALISTA DE REDES
        REDES DE COMPUTADORES
        Introdução aos conteúdos deste eixo.
        1.1. Modelos de referência.
        1.2. Protocolos de rede.
        """

        conteudo = _conteudo_para_verticalizar(edital_text, "Analista de Redes")

        self.assertEqual([materia["materia"] for materia in conteudo], ["REDES DE COMPUTADORES"])
        self.assertEqual(
            [topico["texto"] for topico in conteudo[0]["topicos"]],
            [
                "Introdução aos conteúdos deste eixo",
                "Modelos de referência",
                "Protocolos de rede",
            ],
        )

    def test_splits_automatically_extracted_topics_over_the_editor_limit(self):
        long_topic = "Conteúdo programático " + "informação complementar " * 120
        edital_text = f"""
        CONHECIMENTOS GERAIS
        LÍNGUA PORTUGUESA
        1. {long_topic}
        CONHECIMENTOS ESPECÍFICOS
        CARGO: ANALISTA DE REDES
        REDES DE COMPUTADORES
        1. Roteamento IP.
        """

        conteudo = _conteudo_para_verticalizar(edital_text, "Analista de Redes")
        normalizado = _normalizar_conteudo_verticalizado(conteudo)
        portugues = next(
            materia for materia in normalizado
            if materia["materia"] == "Língua Portuguesa"
        )

        self.assertGreaterEqual(len(portugues["topicos"]), 2)
        self.assertTrue(all(
            len(topico["texto"]) <= 2000
            for materia in normalizado
            for topico in materia["topicos"]
        ))


class EstudosEditalVerticalizadoScheduleTests(unittest.TestCase):
    def setUp(self):
        self.engine_original = main.engine
        self.engine = create_engine("sqlite://")
        SQLModel.metadata.create_all(self.engine)
        main.engine = self.engine

    def tearDown(self):
        main.engine = self.engine_original
        self.engine.dispose()

    def _criar_concurso_e_edital(self, conteudo):
        with Session(self.engine) as session:
            concurso = EstudoConcurso(
                usuario_id=1,
                nome="Concurso de teste",
                cargo="Analista",
                ativo=True,
                modo_quadro="semanal",
            )
            session.add(concurso)
            session.commit()
            session.refresh(concurso)
            session.add(EstudoEditalVerticalizado(
                usuario_id=1,
                concurso_id=concurso.id,
                conteudo_json=json.dumps(conteudo),
            ))
            session.commit()
            return concurso.id

    def test_saves_question_record_with_a_valid_topic(self):
        conteudo = _normalizar_conteudo_verticalizado([
            {
                "materia": "Português",
                "topicos": [{"texto": "Acentuação"}],
            }
        ])
        id_topico = conteudo[0]["topicos"][0]["id"]
        self._criar_concurso_e_edital(conteudo)

        resposta = asyncio.run(main.save_estudos(
            SimpleNamespace(cookies={"user_id": "1"}),
            registro_id=None,
            data_estudo=datetime.now().date().isoformat(),
            horario_inicio="",
            horario_fim="",
            assunto="Português",
            topico_id=id_topico,
            tipo_registro="estudo",
            nome_simulado="",
            quantidade_questoes=10,
            total_acertos=8,
            total_erros=2,
            observacao="",
            status="concluido",
        ))

        with Session(self.engine) as session:
            registro = session.exec(select(EstudoSessao)).one()
        self.assertIn("success=ok", resposta.headers["location"])
        self.assertEqual(registro.topico_id, id_topico)
        self.assertEqual(registro.quantidade_questoes, 10)
        self.assertEqual(registro.total_acertos, 8)

    def test_rejects_a_topic_that_belongs_to_a_different_subject(self):
        conteudo = _normalizar_conteudo_verticalizado([
            {
                "materia": "Português",
                "topicos": [{"texto": "Acentuação"}],
            }
        ])
        id_topico = conteudo[0]["topicos"][0]["id"]
        self._criar_concurso_e_edital(conteudo)

        resposta = asyncio.run(main.save_estudos(
            SimpleNamespace(cookies={"user_id": "1"}),
            registro_id=None,
            data_estudo=datetime.now().date().isoformat(),
            horario_inicio="",
            horario_fim="",
            assunto="História",
            topico_id=id_topico,
            tipo_registro="estudo",
            nome_simulado="",
            quantidade_questoes=10,
            total_acertos=8,
            total_erros=2,
            observacao="",
            status="concluido",
        ))

        with Session(self.engine) as session:
            registros = session.exec(select(EstudoSessao)).all()
        self.assertIn("success=erro_topico", resposta.headers["location"])
        self.assertEqual(registros, [])

    def test_requires_a_topic_for_normal_study_records(self):
        conteudo = _normalizar_conteudo_verticalizado([
            {
                "materia": "Português",
                "topicos": [{"texto": "Acentuação"}],
            }
        ])
        self._criar_concurso_e_edital(conteudo)

        resposta = asyncio.run(main.save_estudos(
            SimpleNamespace(cookies={"user_id": "1"}),
            registro_id=None,
            data_estudo=datetime.now().date().isoformat(),
            horario_inicio="",
            horario_fim="",
            assunto="Português",
            topico_id="",
            tipo_registro="estudo",
            nome_simulado="",
            quantidade_questoes=10,
            total_acertos=8,
            total_erros=2,
            observacao="",
            status="concluido",
        ))

        with Session(self.engine) as session:
            registros = session.exec(select(EstudoSessao)).all()
        self.assertIn("success=erro_topico", resposta.headers["location"])
        self.assertEqual(registros, [])

    def test_weekly_action_preserves_existing_cell_and_fills_empty_cells(self):
        concurso_id = self._criar_concurso_e_edital([
            {
                "materia": "Português",
                "topicos": [
                    {"texto": "Tópico pendente 1", "status": "nao_iniciado"},
                    {"texto": "Tópico pendente 2", "status": "revisar"},
                ],
            }
        ])
        hoje = datetime.now().date()
        semana_inicio = hoje - timedelta(days=hoje.weekday())
        with Session(self.engine) as session:
            existente = EstudoPlano(
                usuario_id=1,
                concurso_id=concurso_id,
                semana_inicio=semana_inicio,
                materia="Matéria preexistente",
                dias_semana="Segunda",
                dia_semana="Segunda",
                slot=0,
                horario_inicio="21:00",
                horario_fim="22:00",
            )
            session.add(existente)
            session.commit()
            id_existente = existente.id

        resposta = asyncio.run(main.adicionar_topicos_ao_quadro(
            SimpleNamespace(cookies={"user_id": "1"})
        ))
        resposta_repetida = asyncio.run(main.adicionar_topicos_ao_quadro(
            SimpleNamespace(cookies={"user_id": "1"})
        ))

        with Session(self.engine) as session:
            planos = session.exec(
                select(EstudoPlano).where(
                    EstudoPlano.usuario_id == 1,
                    EstudoPlano.concurso_id == concurso_id,
                    EstudoPlano.semana_inicio == semana_inicio,
                )
            ).all()
        plano_preservado = next(plano for plano in planos if plano.id == id_existente)
        self.assertEqual(resposta.status_code, 303)
        self.assertIn("erro=sem_pendentes", resposta_repetida.headers["location"])
        self.assertEqual(plano_preservado.materia, "Matéria preexistente")
        self.assertEqual(len(planos), 3)
        self.assertEqual(
            {plano.materia for plano in planos} - {"Matéria preexistente"},
            {"Português: Tópico pendente 1", "Português: Tópico pendente 2"},
        )

    def test_weekly_action_refuses_to_change_a_simple_existing_plan(self):
        concurso_id = self._criar_concurso_e_edital([
            {
                "materia": "Português",
                "topicos": [{"texto": "Tópico pendente", "status": "nao_iniciado"}],
            }
        ])
        hoje = datetime.now().date()
        semana_inicio = hoje - timedelta(days=hoje.weekday())
        with Session(self.engine) as session:
            session.add(EstudoPlano(
                usuario_id=1,
                concurso_id=concurso_id,
                semana_inicio=semana_inicio,
                materia="Plano simples",
                dias_semana="Segunda",
            ))
            session.commit()

        resposta = asyncio.run(main.adicionar_topicos_ao_quadro(
            SimpleNamespace(cookies={"user_id": "1"})
        ))

        with Session(self.engine) as session:
            planos = session.exec(
                select(EstudoPlano).where(
                    EstudoPlano.usuario_id == 1,
                    EstudoPlano.concurso_id == concurso_id,
                    EstudoPlano.semana_inicio == semana_inicio,
                )
            ).all()
        self.assertIn("erro=quadro_ocupado", resposta.headers["location"])
        self.assertEqual([plano.materia for plano in planos], ["Plano simples"])


class EstudosEditalVerticalizadoTemplateTests(unittest.TestCase):
    def test_status_forms_keep_the_original_subject_and_topic_indexes(self):
        template_dir = Path(__file__).parent / "templates"
        loader = ChoiceLoader([
            DictLoader({"base.html": "{% block content %}{% endblock %}"}),
            FileSystemLoader(str(template_dir)),
        ])
        template = Environment(loader=loader).get_template("estudos_edital_verticalizado.html")
        html = template.render(
            config=SimpleNamespace(APP_NAME="Portal"),
            concurso_ativo=SimpleNamespace(nome="TJRO", cargo="Analista", modo_quadro="semanal"),
            registro_edital=SimpleNamespace(edital_nome="Edital", cargo="Analista"),
            conteudo_edital=[
                {"materia": "Português", "pagina": "42", "percentual_acertos": 75.0, "topicos": [
                    {"texto": "Tópico A", "status": "nao_iniciado", "percentual_acertos": 80.0},
                    {"texto": "Tópico B", "status": "nao_iniciado", "percentual_acertos": None},
                ]},
                {"materia": "História", "pagina": "42", "percentual_acertos": None, "topicos": [
                    {"texto": "Tópico C", "status": "nao_iniciado", "percentual_acertos": None},
                ]},
            ],
            analise_disponivel=None,
            modo_editor=False,
            origem_preview="",
            erro=None,
            salvo=None,
            atualizado=None,
            filtro_status="todos",
            contagem_status={"nao_iniciado": 3, "estudando": 0, "concluido": 0, "revisar": 0},
            total_topicos=3,
            total_concluidos=0,
            percentual_concluido=0,
            quadro_quantidade=None,
            quadro_restante=None,
        )

        indices = [
            (int(materia), int(topico))
            for materia, topico in re.findall(
                r'name="materia_index" value="(\d+)"\s*>\s*'
                r'<input type="hidden" name="topico_index" value="(\d+)"',
                html,
            )
        ]
        self.assertEqual(indices, [(0, 0), (0, 1), (1, 0)])
        self.assertIn("Acertos:", html)
        self.assertIn("75%", html)
        self.assertIn("80%", html)
        self.assertIn("—", html)


class EstudosRaioXTemplateTests(unittest.TestCase):
    def test_shows_subjects_without_expanding_program_topics(self):
        template_dir = Path(__file__).parent / "templates"
        loader = ChoiceLoader([
            DictLoader({"base.html": "{% block content %}{% endblock %}"}),
            FileSystemLoader(str(template_dir)),
        ])
        template = Environment(loader=loader).get_template("estudos_raio_x.html")
        resumo = SimpleNamespace(
            paginas=1,
            descricao="Descrição",
            estilo="Estilo",
            formato="Formato",
            como_cobra=[],
            armadilhas_banca=[],
            escopo="Conteúdo do edital",
            linha_cargo="Técnico de TI",
            prioridades=[],
            foco=[],
            alertas=[],
            limites=[],
            referencia_provas="#",
        )
        html = template.render(
            config=SimpleNamespace(APP_NAME="Portal"),
            analise=SimpleNamespace(
                banca="Banca",
                cargo="Técnico de TI",
                edital_nome="edital.pdf",
                id=1,
            ),
            dados=SimpleNamespace(
                analise=resumo,
                materias={
                    "gerais": ["Língua Portuguesa"],
                    "especificas": ["Tecnologia da Informação"],
                    "topicos": {
                        "Língua Portuguesa": ["Tópico detalhado"],
                    },
                },
                fontes=[],
            ),
            bancas=[],
        )

        self.assertIn("Língua Portuguesa", html)
        self.assertIn("Tecnologia da Informação", html)
        self.assertNotIn("Tópico detalhado", html)


if __name__ == "__main__":
    unittest.main()
