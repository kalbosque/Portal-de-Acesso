import unittest
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi import BackgroundTasks
from sqlalchemy import create_engine, delete
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel

import api_atendimento_agenda
import api_whatsapp
from models import AtendimentoAgendaColaborador, AtendimentoAgendamento, MensagemWhatsAppAgendada


class AtendimentoAgendaFeatureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        SQLModel.metadata.create_all(
            cls.engine,
            tables=[
                AtendimentoAgendaColaborador.__table__,
                AtendimentoAgendamento.__table__,
                MensagemWhatsAppAgendada.__table__,
            ],
        )

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()

    def setUp(self):
        self.original_engine = api_atendimento_agenda.engine
        api_atendimento_agenda.engine = self.engine
        with Session(self.engine) as session:
            session.exec(delete(MensagemWhatsAppAgendada))
            session.exec(delete(AtendimentoAgendamento))
            session.exec(delete(AtendimentoAgendaColaborador))
            session.commit()

    def tearDown(self):
        api_atendimento_agenda.engine = self.original_engine

    def add_appointment(self, tenant_id, phone, title, when, status="agendado", collaborator_id=None):
        with Session(self.engine) as session:
            item = AtendimentoAgendamento(
                nome_cliente="Cliente",
                telefone=phone,
                titulo=title,
                data_hora=when,
                status=status,
                empresa_atendimento_id=tenant_id,
                colaborador_id=collaborator_id,
            )
            session.add(item)
            session.commit()
            session.refresh(item)
            return item.id

    def test_agenda_date_filter_and_independent_pagination(self):
        today = date.today()
        start, _ = api_atendimento_agenda._day_bounds_utc(today)
        tomorrow, _ = api_atendimento_agenda._day_bounds_utc(today + timedelta(days=1))
        self.add_appointment(10, "15551234567", "Corte antigo", start + timedelta(hours=2))
        self.add_appointment(10, "15551234567", "Corte recente", start + timedelta(hours=4))
        self.add_appointment(10, "15551234567", "Amanhã", tomorrow + timedelta(hours=2))
        self.add_appointment(20, "15551234567", "Outra empresa", start + timedelta(hours=5))
        with Session(self.engine) as session:
            session.add_all([
                MensagemWhatsAppAgendada(
                    nome_destinatario="Cliente",
                    telefone="15551234567",
                    mensagem="Hoje",
                    data_hora=start + timedelta(hours=3),
                    instancia="empresa-10",
                    empresa_atendimento_id=10,
                ),
                MensagemWhatsAppAgendada(
                    nome_destinatario="Cliente",
                    telefone="15551234567",
                    mensagem="Amanhã",
                    data_hora=tomorrow + timedelta(hours=3),
                    instancia="empresa-10",
                    empresa_atendimento_id=10,
                ),
            ])
            session.commit()

        with (
            patch.object(api_whatsapp, "_require_atendimento_access"),
            patch.object(api_atendimento_agenda, "_tenant_id", return_value=10),
            patch.object(api_atendimento_agenda, "get_agenda_settings", return_value={"enabled": True}),
        ):
            first_page = api_atendimento_agenda.get_agenda(
                MagicMock(),
                data_inicio=today,
                data_fim=today,
                appointments_page=1,
                messages_page=1,
                page_size=1,
            )
            second_page = api_atendimento_agenda.get_agenda(
                MagicMock(),
                data_inicio=today,
                data_fim=today,
                appointments_page=2,
                messages_page=1,
                page_size=1,
            )

        self.assertEqual(first_page["appointments_total"], 2)
        self.assertEqual(first_page["messages_total"], 1)
        self.assertEqual(first_page["appointments"][0]["titulo"], "Corte recente")
        self.assertEqual(second_page["appointments"][0]["titulo"], "Corte antigo")

    def test_assignment_rejects_collaborator_from_another_company(self):
        with Session(self.engine) as session:
            collaborator = AtendimentoAgendaColaborador(nome="Equipe B", empresa_atendimento_id=20)
            session.add(collaborator)
            session.commit()
            session.refresh(collaborator)
            collaborator_id = collaborator.id
        appointment_id = self.add_appointment(
            10,
            "15551234567",
            "Corte",
            datetime.now(timezone.utc) + timedelta(days=1),
        )

        with (
            patch.object(api_whatsapp, "_require_atendimento_access"),
            patch.object(api_atendimento_agenda, "_tenant_id", return_value=10),
        ):
            with self.assertRaises(api_atendimento_agenda.HTTPException) as error:
                api_atendimento_agenda.assign_appointment_collaborator(
                    appointment_id,
                    MagicMock(),
                    {"colaborador_id": collaborator_id},
                )

        self.assertEqual(error.exception.status_code, 404)
        with Session(self.engine) as session:
            appointment = session.get(AtendimentoAgendamento, appointment_id)
        self.assertIsNone(appointment.colaborador_id)

    def test_customer_history_is_phone_and_tenant_scoped_with_collaborator(self):
        with Session(self.engine) as session:
            company_a = AtendimentoAgendaColaborador(nome="Ana", empresa_atendimento_id=10)
            company_b = AtendimentoAgendaColaborador(nome="Beto", empresa_atendimento_id=20)
            session.add_all([company_a, company_b])
            session.commit()
            session.refresh(company_a)
            session.refresh(company_b)
            company_a_id = company_a.id
            company_b_id = company_b.id

        old_date = datetime.now(timezone.utc) - timedelta(days=3)
        self.add_appointment(10, "15551234567", "Corte", old_date, collaborator_id=company_a_id)
        self.add_appointment(20, "15551234567", "Outra empresa", old_date, collaborator_id=company_b_id)
        self.add_appointment(
            10,
            "15551234567",
            "Vínculo de outra empresa",
            old_date + timedelta(minutes=1),
            collaborator_id=company_b_id,
        )
        self.add_appointment(10, "15557654321", "Outro telefone", old_date)

        with patch.object(api_atendimento_agenda, "atendimento_multiempresa_enabled", return_value=True):
            history = api_atendimento_agenda.consultar_historico_agendamentos_cliente(
                "15551234567",
                tenant_id=10,
            )

        self.assertEqual(len(history), 2)
        self.assertEqual(history[0]["titulo"], "Vínculo de outra empresa")
        self.assertIsNone(history[0]["colaborador_nome"])
        self.assertEqual(history[1]["titulo"], "Corte")
        self.assertEqual(history[1]["colaborador_nome"], "Ana")

    def test_booking_availability_is_per_collaborator_and_unassigned_slots_block_all(self):
        tomorrow = datetime.now().astimezone().date() + timedelta(days=1)
        start = datetime.combine(tomorrow, datetime.min.time(), tzinfo=api_atendimento_agenda._local_timezone())
        settings = {
            "dias_semana": list(range(7)),
            "hora_abertura": "08:00",
            "hora_fechamento": "18:00",
            "duracao_minutos": 60,
            "almoco_inicio": None,
            "almoco_fim": None,
        }
        with Session(self.engine) as session:
            anna = AtendimentoAgendaColaborador(nome="Ana", empresa_atendimento_id=10)
            bruno = AtendimentoAgendaColaborador(nome="Bruno", empresa_atendimento_id=10)
            session.add_all([anna, bruno])
            session.commit()
            session.refresh(anna)
            session.refresh(bruno)
            anna_id = anna.id
            bruno_id = bruno.id

        self.add_appointment(
            10,
            "15551234567",
            "Com Ana",
            start.replace(hour=10).astimezone(timezone.utc),
            collaborator_id=anna_id,
        )
        self.add_appointment(
            10,
            "15551234567",
            "Sem responsável",
            start.replace(hour=12).astimezone(timezone.utc),
        )

        with Session(self.engine) as session:
            anna_booked = api_atendimento_agenda._booked_starts(session, tomorrow, 10, anna_id)
            bruno_booked = api_atendimento_agenda._booked_starts(session, tomorrow, 10, bruno_id)
        anna_booked = [value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value for value in anna_booked]
        bruno_booked = [value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value for value in bruno_booked]
        now = datetime.combine(tomorrow, datetime.min.time(), tzinfo=api_atendimento_agenda._local_timezone())
        anna_slots = api_atendimento_agenda._available_slots(tomorrow, anna_booked, now=now, settings=settings)
        bruno_slots = api_atendimento_agenda._available_slots(tomorrow, bruno_booked, now=now, settings=settings)

        self.assertNotIn("10:00", anna_slots)
        self.assertIn("10:00", bruno_slots)
        self.assertNotIn("12:00", anna_slots)
        self.assertNotIn("12:00", bruno_slots)

    def test_bot_can_book_same_time_for_different_collaborators(self):
        tomorrow = datetime.now().astimezone().date() + timedelta(days=1)
        date_input = tomorrow.strftime("%d/%m/%Y")
        time_input = "10:00"
        with Session(self.engine) as session:
            anna = AtendimentoAgendaColaborador(nome="Ana", empresa_atendimento_id=10)
            bruno = AtendimentoAgendaColaborador(nome="Bruno", empresa_atendimento_id=10)
            session.add_all([anna, bruno])
            session.commit()
            session.refresh(anna)
            session.refresh(bruno)

        settings = {
            "dias_semana": list(range(7)),
            "hora_abertura": "08:00",
            "hora_fechamento": "18:00",
            "duracao_minutos": 60,
            "almoco_inicio": None,
            "almoco_fim": None,
        }
        original_booked_starts = api_atendimento_agenda._booked_starts

        def booked_starts_with_utc_timezone(*args, **kwargs):
            values = original_booked_starts(*args, **kwargs)
            return [value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value for value in values]

        with (
            patch.object(api_atendimento_agenda, "get_agenda_settings", return_value=settings),
            patch.object(api_atendimento_agenda, "_booked_starts", side_effect=booked_starts_with_utc_timezone),
        ):
            anna_result = api_atendimento_agenda.agendar_horario_bot(
                "Cliente A", "15551234567", date_input, time_input, "Corte", 10, anna.id
            )
            bruno_result = api_atendimento_agenda.agendar_horario_bot(
                "Cliente B", "15557654321", date_input, time_input, "Barba", 10, bruno.id
            )
            anna_duplicate = api_atendimento_agenda.agendar_horario_bot(
                "Cliente C", "15559876543", date_input, time_input, "Corte", 10, anna.id
            )

        self.assertTrue(anna_result[0])
        self.assertTrue(bruno_result[0])
        self.assertFalse(anna_duplicate[0])

    def test_deleting_collaborator_preserves_past_appointment_name(self):
        with Session(self.engine) as session:
            collaborator = AtendimentoAgendaColaborador(nome="Ana", empresa_atendimento_id=10)
            session.add(collaborator)
            session.commit()
            session.refresh(collaborator)
            collaborator_id = collaborator.id
        appointment_id = self.add_appointment(
            10,
            "15551234567",
            "Corte",
            datetime.now(timezone.utc) - timedelta(days=1),
            collaborator_id=collaborator_id,
        )

        with (
            patch.object(api_whatsapp, "_require_atendimento_access"),
            patch.object(api_atendimento_agenda, "_tenant_id", return_value=10),
            patch.object(api_atendimento_agenda, "_require_agenda_company"),
        ):
            result = api_atendimento_agenda.delete_agenda_collaborator(collaborator_id, MagicMock())

        self.assertTrue(result["success"])
        with Session(self.engine) as session:
            appointment = session.get(AtendimentoAgendamento, appointment_id)
            deleted_collaborator = session.get(AtendimentoAgendaColaborador, collaborator_id)
        self.assertIsNone(deleted_collaborator)
        self.assertIsNone(appointment.colaborador_id)
        self.assertEqual(appointment.colaborador_nome, "Ana")

    def test_deleting_collaborator_unassigns_upcoming_booking(self):
        with Session(self.engine) as session:
            collaborator = AtendimentoAgendaColaborador(nome="Ana", empresa_atendimento_id=10)
            session.add(collaborator)
            session.commit()
            session.refresh(collaborator)
            collaborator_id = collaborator.id
        appointment_id = self.add_appointment(
            10,
            "15551234567",
            "Corte",
            datetime.now(timezone.utc) + timedelta(days=1),
            collaborator_id=collaborator_id,
        )

        with (
            patch.object(api_whatsapp, "_require_atendimento_access"),
            patch.object(api_atendimento_agenda, "_tenant_id", return_value=10),
            patch.object(api_atendimento_agenda, "_require_agenda_company"),
        ):
            result = api_atendimento_agenda.delete_agenda_collaborator(collaborator_id, MagicMock())

        self.assertTrue(result["success"])
        with Session(self.engine) as session:
            collaborator = session.get(AtendimentoAgendaColaborador, collaborator_id)
            appointment = session.get(AtendimentoAgendamento, appointment_id)
        self.assertIsNone(collaborator)
        self.assertIsNone(appointment.colaborador_id)
        self.assertEqual(appointment.colaborador_nome, "Ana")
        self.assertEqual(appointment.status, "agendado")

    def test_whatsapp_booking_prompts_for_staff_and_saves_selection(self):
        phone = "15550001111"
        pending_key = f"10:{phone}"
        api_whatsapp._agenda_pending_slots.pop(pending_key, None)
        api_whatsapp._agenda_pending_collaborator_choices.pop(pending_key, None)
        api_whatsapp._agenda_pending_collaborators.pop(pending_key, None)
        anna = SimpleNamespace(id=31, nome="Ana")
        collaborators = [anna, SimpleNamespace(id=32, nome="Bruno")]
        booked_at = datetime.now(timezone.utc) + timedelta(days=2)

        with (
            patch.object(api_whatsapp, "get_whatsapp_config", return_value={}),
            patch.object(api_whatsapp, "tenant_id_for_instance", return_value=10),
            patch.object(
                api_atendimento_agenda,
                "get_agenda_settings",
                return_value={"enabled": True, "estabelecimento_nome": "Barbearia"},
            ),
            patch.object(api_atendimento_agenda, "listar_colaboradores_agenda", return_value=collaborators),
            patch.object(api_atendimento_agenda, "proximos_horarios_formatados", return_value="Hoje: 10:00"),
            patch.object(
                api_atendimento_agenda,
                "proximos_horarios_interativos",
                return_value=[{"label": "Hoje", "data": "16/12", "slots": ["10:00"]}],
            ),
            patch.object(
                api_atendimento_agenda,
                "agendar_horario_bot",
                return_value=(True, "Agendado", booked_at),
            ) as book_appointment,
        ):
            initial_tasks = BackgroundTasks()
            api_whatsapp._handle_agendamento_bot_interaction(
                phone, "Cliente", "1", "instance", 1, False, initial_tasks
            )
            self.assertIn(pending_key, api_whatsapp._agenda_pending_collaborator_choices)

            selected_tasks = BackgroundTasks()
            api_whatsapp._handle_agendamento_bot_interaction(
                phone, "Cliente", "1", "instance", 1, False, selected_tasks
            )
            self.assertEqual(api_whatsapp._agenda_pending_collaborators[pending_key][0], 31)

            slot_tasks = BackgroundTasks()
            api_whatsapp._handle_agendamento_bot_interaction(
                phone, "Cliente", "agenda_slot|16/12|10:00", "instance", 1, False, slot_tasks
            )
            booking_tasks = BackgroundTasks()
            api_whatsapp._handle_agendamento_bot_interaction(
                phone, "Cliente", "Corte", "instance", 1, False, booking_tasks
            )

        self.assertEqual(book_appointment.call_args.kwargs["collaborator_id"], 31)
        self.assertNotIn(pending_key, api_whatsapp._agenda_pending_collaborators)
        self.assertTrue(any("Ana" in str(task.args) for task in booking_tasks.tasks))


if __name__ == "__main__":
    unittest.main()
