import unittest

from main import _materias_analista_sistemas_rondonia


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


if __name__ == "__main__":
    unittest.main()
