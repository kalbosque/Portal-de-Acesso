import os
import shutil
import base64
import json
import mimetypes
import uuid
import urllib.parse
from html.parser import HTMLParser
import requests
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from typing import Optional

from fastapi import APIRouter, Request, Form, UploadFile, File, HTTPException, BackgroundTasks
from fastapi.responses import RedirectResponse, JSONResponse
from starlette.concurrency import run_in_threadpool
from sqlmodel import Session, select, func, desc
from sqlalchemy import text

from models import Chamado, ChamadoInteracao, Impressora, TipoProblema
from database import engine
from auth_utils import get_signed_cookie
from notifications import send_alert
from websocket_manager import manager
import api_whatsapp
from atendimento_tenant_context import resolve_context

router = APIRouter(prefix="/api/tickets", tags=["Tickets"])

UPLOADS_DIR = "public_html/uploads"
os.makedirs(UPLOADS_DIR, exist_ok=True)
DISPLAY_TIMEZONE = ZoneInfo("America/Porto_Velho")

# ─── Helpers ────────────────────────────────────────────────────────────────

def _get_user(request: Request):
    name = get_signed_cookie(request, "user_name", "Desconhecido")
    role = get_signed_cookie(request, "user_role", "operator")
    return name, role


def _calc_sla(prioridade: str) -> datetime:
    hours = {"Alta": 4, "Media": 24, "Baixa": 72}.get(prioridade, 24)
    return datetime.now(timezone.utc) + timedelta(hours=hours)


def _display_datetime(value: datetime) -> datetime:
    """Exibe timestamps no horário de Rondônia.

    Quando o driver retorna um timestamptz sem tzinfo, o PostgreSQL já o
    formatou no fuso local do container. Tratar esse valor como UTC causaria
    uma diferença de quatro horas na conversa.
    """
    # A tabela legada usa timestamp without time zone. O valor já representa
    # o relógio local de Rondônia; remover qualquer tzinfo artificial impede
    # a conversão indevida de 16:01 para 12:01.
    value = value.replace(tzinfo=None).replace(tzinfo=DISPLAY_TIMEZONE)
    return value.astimezone(DISPLAY_TIMEZONE)


def _check_whatsapp_instance_access(request: Request, chamado: Chamado):
    if chamado.origem == "WhatsApp" and not api_whatsapp.user_can_access_instance(request, chamado.whatsapp_instance):
        raise HTTPException(status_code=403, detail="Você não tem permissão para este número WhatsApp.")


# ─── Contagem de tickets (usado no badge do menu) ───────────────────────────

def _get_ticket_for_request(session: Session, ticket_id: int, request: Request):
    """Busca um chamado respeitando a empresa quando o recurso estiver ativo."""
    context = resolve_context(request)
    stmt = select(Chamado).where(Chamado.id == ticket_id)
    if context.enabled and context.tenant_id is not None:
        stmt = stmt.where(Chamado.empresa_atendimento_id == context.tenant_id)
    return session.exec(stmt).first()


def _tenant_conditions(request: Request):
    context = resolve_context(request)
    if context.enabled and context.tenant_id is not None:
        return [Chamado.empresa_atendimento_id == context.tenant_id]
    return []


@router.get("/count")
def get_ticket_count(request: Request):
    user_name, user_role = _get_user(request)
    tenant_conditions = _tenant_conditions(request)
    with Session(engine) as session:
        if user_role == "admin":
            count = session.exec(
                select(func.count(Chamado.id)).where(Chamado.status != "Resolvido", *tenant_conditions)
            ).one()
        else:
            count = session.exec(
                select(func.count(Chamado.id))
                .where(Chamado.usuario == user_name, Chamado.status != "Resolvido", *tenant_conditions)
            ).one()
    return {"count": count}


# ─── Status global (polling para toasts em tempo real) ──────────────────────

@router.get("/status_global")
def status_global(request: Request):
    user_name, user_role = _get_user(request)
    tenant_conditions = _tenant_conditions(request)
    with Session(engine) as session:
        stmt = select(Chamado.id, Chamado.status, Chamado.usuario, Chamado.unread_admin, Chamado.unread_user).where(*tenant_conditions)
        chamados = session.exec(stmt).all()
        
        abertos = 0
        resolvidos_meus = 0
        unread_list = {}
        
        for cid, status, usu, un_admin, un_user in chamados:
            if status == "Aberto":
                abertos += 1
            if status == "Resolvido" and usu == user_name:
                resolvidos_meus += 1
            if user_role == "admin" and un_admin and un_admin > 0:
                unread_list[str(cid)] = un_admin
            elif user_role != "admin" and usu == user_name and un_user and un_user > 0:
                unread_list[str(cid)] = un_user

        latest_msg_stmt = select(ChamadoInteracao.id, ChamadoInteracao.chamado_id).order_by(desc(ChamadoInteracao.id)).limit(1)
        if tenant_conditions:
            latest_msg_stmt = latest_msg_stmt.join(Chamado, Chamado.id == ChamadoInteracao.chamado_id).where(*tenant_conditions)
        latest_msg = session.exec(latest_msg_stmt).first()

        return {
            "abertos": abertos,
            "meus_resolvidos": resolvidos_meus,
            "latest_msg_id": latest_msg.id if latest_msg else 0,
            "latest_chamado_id": latest_msg.chamado_id if latest_msg else 0,
            "unread_list": unread_list,
        }


# ─── Abrir chamado (POST form) ───────────────────────────────────────────────

@router.post("/abrir")
async def create_ticket(
    request: Request,
    background_tasks: BackgroundTasks,
    titulo: str = Form(""),
    titulo_custom: str = Form(""),
    descricao: str = Form(...),
    prioridade: str = Form("Media"),
    categoria: str = Form("Outros"),
    equipamento_id: str = Form(""),
    anexo: UploadFile = File(None),
    usuario_kiosk: str = Form(None),
    custom_redirect: str = Form(None),
):
    user_name, _ = _get_user(request)
    tenant_context = resolve_context(request)
    if usuario_kiosk and (user_name == "Desconhecido" or not user_name):
        user_name = usuario_kiosk

    titulo_final = titulo_custom.strip() if titulo_custom.strip() else titulo.strip() or "Suporte Técnico"

    anexo_url = None
    if anexo and anexo.filename:
        ext = os.path.splitext(anexo.filename)[1]
        fname = f"{datetime.now().strftime('%Y%m%d%H%M%S')}_{user_name}{ext}"
        dest = os.path.join(UPLOADS_DIR, fname)
        with open(dest, "wb") as f:
            shutil.copyfileobj(anexo.file, f)
        anexo_url = f"/uploads/{fname}"

    with Session(engine) as session:
        chamado = Chamado(
            usuario=user_name,
            titulo=titulo_final,
            categoria=categoria,
            descricao=descricao,
            prioridade=prioridade,
            equipamento_id=equipamento_id or None,
            anexo_url=anexo_url,
            ip_address=request.client.host,
            user_agent=request.headers.get("user-agent", ""),
            vencimento_sla=_calc_sla(prioridade),
            empresa_atendimento_id=tenant_context.tenant_id,
        )
        session.add(chamado)
        session.commit()
        session.refresh(chamado)
        ticket_id = chamado.id

    # Notificação Telegram para tickets Alta prioridade
    if prioridade == "Alta":
        msg = (
            f"🚨 <b>NOVO CHAMADO URGENTE!</b>\n\n"
            f"🆔 Ticket #<b>{ticket_id}</b>\n"
            f"👤 Usuário: <b>{user_name}</b>\n"
            f"📋 Assunto: <b>{titulo_final}</b>\n"
            f"📁 Categoria: {categoria}\n"
            f"⚡ Prioridade: <b>ALTA</b>\n\n"
            f"📝 {descricao[:200]}{'...' if len(descricao) > 200 else ''}"
        )
        background_tasks.add_task(send_alert, msg)

    # Broadcast WebSocket para atualizar todos os painéis em tempo real
    background_tasks.add_task(
        manager.broadcast,
        {"event": "new_ticket", "ticket_id": ticket_id, "prioridade": prioridade, "usuario": user_name}
    )

    if custom_redirect:
        return RedirectResponse(url=f"{custom_redirect}?success=1", status_code=303)
    return RedirectResponse(url=f"/chamados?success=Chamado+%23{ticket_id}+aberto!", status_code=303)


# ─── Atualizar status ────────────────────────────────────────────────
@router.post("/atualizar_status")
async def update_status(request: Request, background_tasks: BackgroundTasks):
    user_name, user_role = _get_user(request)

    data = await request.json()
    ticket_id = data.get("id")
    new_status = data.get("status")

    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, ticket_id, request)
        if not chamado:
            raise HTTPException(status_code=404, detail="Chamado não encontrado")
        
        chamado.status = new_status
        if new_status == "Em Atendimento" and not chamado.assigned_user:
            chamado.assigned_user = user_name
            
        if new_status == "Resolvido":
            chamado.data_resolucao = datetime.now(timezone.utc)
            
        session.commit()
        session.refresh(chamado)

        if chamado.origem == "WhatsApp" and chamado.whatsapp_cliente:
            from api_whatsapp import send_whatsapp_text
            if new_status == "Resolvido":
                msg_wa = f"Seu chamado #{chamado.id} foi finalizado."
                background_tasks.add_task(send_whatsapp_text, chamado.whatsapp_cliente, msg_wa, chamado.whatsapp_instance)
            elif new_status == "Em Atendimento":
                msg_wa = f"Seu chamado #{chamado.id} foi assumido e já está em atendimento com {user_name}."
                background_tasks.add_task(send_whatsapp_text, chamado.whatsapp_cliente, msg_wa, chamado.whatsapp_instance)

    background_tasks.add_task(
        manager.broadcast,
        {"event": "ticket_updated", "ticket_id": ticket_id, "status": new_status}
    )
    return {"success": True}


# ─── Finalizar com nota técnica ──────────────────────────────────────

@router.post("/finalizar")
async def finalizar_ticket(request: Request, background_tasks: BackgroundTasks):
    user_name, user_role = _get_user(request)

    data = await request.json()
    ticket_id = data.get("id")
    nota = data.get("nota_tecnica", "")
    send_msg = data.get("send_message", True)

    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, ticket_id, request)
        if not chamado:
            raise HTTPException(status_code=404, detail="Chamado não encontrado")
        chamado.status = "Resolvido"
        if not chamado.assigned_user:
            chamado.assigned_user = user_name
            
        chamado.nota_tecnica = nota
        chamado.data_resolucao = datetime.now(timezone.utc)

        # Captura os dados antes do commit para evitar consultas extras (lazy load)
        chamado_origem = chamado.origem
        chamado_whatsapp = chamado.whatsapp_cliente
        chamado_instance = chamado.whatsapp_instance
        chamado_id = chamado.id

        session.commit()

        if chamado_origem == "WhatsApp" and chamado_whatsapp and send_msg:
            from api_whatsapp import send_whatsapp_text
            msg_resolucao = f"Seu chamado #{chamado_id} foi finalizado."
            if str(nota or '').strip():
                msg_resolucao += f"\n\n*Nota Técnica:* {nota.strip()}"
            background_tasks.add_task(send_whatsapp_text, chamado_whatsapp, msg_resolucao, chamado_instance)

    background_tasks.add_task(
        manager.broadcast,
        {"event": "ticket_resolved", "ticket_id": ticket_id}
    )
    return {"success": True}


@router.post("/resolver/{ticket_id}")
async def resolver_ticket_compat(ticket_id: int, request: Request, background_tasks: BackgroundTasks):
    """Compatibilidade com versões antigas do JavaScript da tela de chamados."""
    user_name, _ = _get_user(request)
    content_type = request.headers.get("content-type", "")
    if "application/json" in content_type:
        data = await request.json()
        nota = data.get("nota_tecnica", "")
    else:
        form = await request.form()
        nota = str(form.get("nota_tecnica", ""))

    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, ticket_id, request)
        if not chamado:
            raise HTTPException(status_code=404, detail="Chamado não encontrado")

        chamado.status = "Resolvido"
        chamado.assigned_user = chamado.assigned_user or user_name
        chamado.nota_tecnica = nota
        chamado.data_resolucao = datetime.now(timezone.utc)
        session.add(chamado)
        session.commit()

    background_tasks.add_task(
        manager.broadcast,
        {"event": "ticket_resolved", "ticket_id": ticket_id}
    )
    return {"success": True}


# ─── Chat / Mural ────────────────────────────────────────────────────────────

# Armazena quem está digitando: {chamado_id: {user: timestamp}}
_typing_store: dict = {}
_typing_schema_ready = False
_favorite_schema_ready = False

def _ensure_typing_schema():
    global _typing_schema_ready
    if _typing_schema_ready:
        return
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE chamados ADD COLUMN IF NOT EXISTS whatsapp_typing_until TIMESTAMP NULL"))
        conn.execute(text("ALTER TABLE chamados ADD COLUMN IF NOT EXISTS whatsapp_typing_media BOOLEAN DEFAULT FALSE"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS responde_a_id INTEGER NULL"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS responde_a_usuario VARCHAR(255) NULL"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS responde_a_texto TEXT NULL"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS whatsapp_message_id VARCHAR(160) NULL"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS whatsapp_remote_jid VARCHAR(180) NULL"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS reacao VARCHAR(32) NULL"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS reacao_quantidade INTEGER DEFAULT 0"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS reacao_detalhes TEXT NULL"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS favorito BOOLEAN DEFAULT FALSE"))
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS whatsapp_status VARCHAR(20) DEFAULT 'sent'"))
    _typing_schema_ready = True


def _ensure_favorite_schema():
    global _favorite_schema_ready
    if _favorite_schema_ready:
        return
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE chamados_interacoes ADD COLUMN IF NOT EXISTS favorito BOOLEAN DEFAULT FALSE"))
    _favorite_schema_ready = True
MESSAGE_EDIT_WINDOW_MINUTES = 15
MESSAGE_DELETE_WINDOW_HOURS = 60

def _message_age(message: ChamadoInteracao):
    data_hora = message.data_hora
    agora = datetime.now(data_hora.tzinfo) if data_hora and data_hora.tzinfo else datetime.now()
    return agora - data_hora if data_hora else timedelta.max


def _message_can_edit(message: ChamadoInteracao, user_name: str) -> bool:
    return message.usuario == user_name and _message_age(message) <= timedelta(minutes=MESSAGE_EDIT_WINDOW_MINUTES)


def _message_can_delete(message: ChamadoInteracao, user_name: str, user_role: str) -> bool:
    return (message.usuario == user_name or user_role == "admin") and _message_age(message) <= timedelta(hours=MESSAGE_DELETE_WINDOW_HOURS)


def _sync_group_history_name(session: Session, chamado: Chamado, messages):
    """Atualiza o rótulo genérico das mensagens antigas de um grupo."""
    group_jid = str(chamado.whatsapp_cliente or "")
    if not group_jid.lower().endswith("@g.us"):
        group_message = next(
            (message for message in reversed(messages) if str(message.whatsapp_remote_jid or "").lower().endswith("@g.us")),
            None,
        )
        if group_message:
            group_jid = str(group_message.whatsapp_remote_jid)
            chamado.whatsapp_cliente = group_jid
            session.add(chamado)
    if not group_jid.lower().endswith("@g.us"):
        return
    old_name = chamado.usuario or ""
    if old_name not in ("", "Grupo WhatsApp", group_jid):
        return
    group_name = api_whatsapp.get_whatsapp_group_name(group_jid, chamado.whatsapp_instance)
    if not group_name:
        return
    chamado.usuario = group_name
    session.add(chamado)
    changed = False
    for message in messages:
        if message.usuario in (old_name, "Grupo WhatsApp", group_jid):
            message.usuario = group_name
            session.add(message)
            changed = True
    if changed:
        session.commit()

# ── GET /api/tickets/chat?chamado_id=X&since_id=Y  (frontend polling) ─────────
@router.get("/chat")
def get_chat_messages(
    chamado_id: int,
    since_id: int = 0,
    before_id: int = 0,
    limit: int = 50,
    request: Request = None,
):
    _ensure_typing_schema()
    _ensure_favorite_schema()
    user_name, user_role = _get_user(request)
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, chamado_id, request)
        if not chamado:
            raise HTTPException(status_code=404)
        _check_whatsapp_instance_access(request, chamado)

        limit = max(1, min(int(limit or 50), 100))
        base_query = select(ChamadoInteracao).where(ChamadoInteracao.chamado_id == chamado_id)
        if before_id:
            # Histórico antigo: busca uma página anterior à mensagem visível.
            msgs = session.exec(
                base_query.where(ChamadoInteracao.id < before_id)
                .order_by(desc(ChamadoInteracao.id))
                .limit(limit)
            ).all()
            msgs.reverse()
        elif since_id:
            # Atualizações novas: mantém a ordem crescente para o polling.
            msgs = session.exec(
                base_query.where(ChamadoInteracao.id > since_id)
                .order_by(ChamadoInteracao.id)
                .limit(limit)
            ).all()
        else:
            # Abertura da conversa: começa pelas mensagens mais recentes.
            msgs = session.exec(
                base_query.order_by(desc(ChamadoInteracao.id)).limit(limit)
            ).all()
            msgs.reverse()
        _sync_group_history_name(session, chamado, msgs)

        status_updates = []
        if since_id and not before_id:
            status_messages = session.exec(
                base_query.where(
                    ChamadoInteracao.whatsapp_status.in_(("delivered", "read")),
                ).order_by(desc(ChamadoInteracao.id)).limit(50)
            ).all()
            status_updates = [
                {"id": message.id, "whatsapp_status": message.whatsapp_status}
                for message in status_messages
            ]

        # Grupos sao conversas abertas: ao abrir/atualizar o historico,
        # qualquer mensagem pendente deve ser considerada lida automaticamente.
        if str(chamado.whatsapp_cliente or "").lower().endswith("@g.us"):
            chamado.unread_admin = 0
            chamado.unread_user = 0
            session.add(chamado)
            session.commit()

        # Deduplicação por whatsapp_message_id (evita mensagens duplicadas do webhook)
        seen_whatsapp_ids = set()
        unique_msgs = []
        for m in msgs:
            external_id = str(m.whatsapp_message_id or '').strip()
            if external_id and external_id in seen_whatsapp_ids:
                continue
            if external_id:
                seen_whatsapp_ids.add(external_id)
            unique_msgs.append(m)

        return {
            "ok": True,
            "has_more": bool(msgs and msgs[0].id > 1 and len(msgs) >= limit),
            "oldest_id": msgs[0].id if msgs else None,
            "newest_id": msgs[-1].id if msgs else None,
            "status_updates": status_updates,
            "messages": [
                {
                    "id": m.id,
                    "usuario": m.usuario,
                    "mensagem": m.mensagem,
                    "responde_a_id": m.responde_a_id,
                    "responde_a_usuario": m.responde_a_usuario,
                    "responde_a_texto": m.responde_a_texto,
                    "whatsapp_message_id": m.whatsapp_message_id,
                    "whatsapp_remote_jid": m.whatsapp_remote_jid,
                    "whatsapp_participant": m.whatsapp_participant,
                    "reacao": m.reacao,
                    "reacao_quantidade": int(getattr(m, "reacao_quantidade", 0) or (1 if m.reacao else 0)),
                    "reacao_detalhes": m.reacao_detalhes or "[]",
                    "favorito": bool(getattr(m, "favorito", False)),
                    "is_me": m.usuario == user_name,
                    "can_edit": _message_can_edit(m, user_name),
                    "can_delete": _message_can_delete(m, user_name, user_role),
                    "whatsapp_status": m.whatsapp_status or "sent",
                    "is_forwarded": bool(getattr(m, "is_forwarded", False)),
                    "link_preview": getattr(m, "link_preview", None),
                    "data_hora": _display_datetime(m.data_hora).strftime("%d/%m/%Y %H:%M:%S"),
                }
                for m in unique_msgs
            ],
        }


# ── POST /api/tickets/chat/send?chamado_id=X  (FormData) ──────────────────────
@router.post("/chat/send")
async def send_chat_message(
    chamado_id: int,
    request: Request,
    background_tasks: BackgroundTasks,
    mensagem: str = Form(""),
    reply_to_id: Optional[int] = Form(None),
    anexo: UploadFile = File(None),
):
    user_name, user_role = _get_user(request)
    with Session(engine) as access_session:
        access_ticket = _get_ticket_for_request(access_session, chamado_id, request)
        if not access_ticket:
            raise HTTPException(status_code=404)
        _check_whatsapp_instance_access(request, access_ticket)
    msg_text = mensagem.strip()
    if not msg_text and not (anexo and anexo.filename):
        raise HTTPException(status_code=400, detail="Mensagem vazia")

    media_payload = None
    if anexo and anexo.filename:
        raw_bytes = await anexo.read()
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="Arquivo vazio")
        if len(raw_bytes) > 25 * 1024 * 1024:
            raise HTTPException(status_code=413, detail="Arquivo maior que 25 MB")
        mime_type = anexo.content_type or mimetypes.guess_type(anexo.filename)[0] or "application/octet-stream"
        if mime_type == "image/gif" or anexo.filename.lower().endswith(".gif"):
            media_type = "gif"
        elif mime_type.startswith("image/"):
            media_type = "image"
        elif mime_type.startswith("video/"):
            media_type = "video"
        elif mime_type.startswith("audio/"):
            media_type = "audio"
        else:
            media_type = "document"
        safe_name = os.path.basename(anexo.filename).replace(" ", "_")
        stored_name = f"{uuid.uuid4().hex}_{safe_name}"
        media_dir = os.path.join(UPLOADS_DIR, "whatsapp_media")
        os.makedirs(media_dir, exist_ok=True)
        with open(os.path.join(media_dir, stored_name), "wb") as output:
            output.write(raw_bytes)
        media_payload = {
            "__wa_media__": True,
            "type": media_type,
            "url": f"/uploads/whatsapp_media/{stored_name}",
            "mime": mime_type,
            "filename": safe_name,
            "size": len(raw_bytes),
            "caption": msg_text,
            "base64": base64.b64encode(raw_bytes).decode("ascii"),
        }
        msg_text = json.dumps({k: v for k, v in media_payload.items() if k != "base64"}, ensure_ascii=False)

    _ensure_typing_schema()
    media_send_args = None
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, chamado_id, request)
        if not chamado:
            raise HTTPException(status_code=404)

        reply = session.get(ChamadoInteracao, reply_to_id) if reply_to_id else None
        if reply and reply.chamado_id != chamado_id:
            reply = None
        msg = ChamadoInteracao(
            chamado_id=chamado_id,
            usuario=user_name,
            mensagem=msg_text,
            responde_a_id=reply.id if reply else None,
            responde_a_usuario=reply.usuario if reply else None,
            responde_a_texto=(reply.mensagem[:500] if reply else None),
        )
        session.add(msg)
        reopened = False
        if chamado.status == "Resolvido":
            chamado.status = "Em Atendimento"
            chamado.assigned_user = user_name
            chamado.data_resolucao = None
            reopened = True

        # Respostas enviadas pelo atendimento WhatsApp não são mensagens
        # recebidas. Nunca marque a própria fila como não lida ao responder.
        if chamado.origem == "WhatsApp":
            chamado.unread_admin = 0
        elif user_role == "admin":
            chamado.unread_user = (chamado.unread_user or 0) + 1
        else:
            chamado.unread_admin = (chamado.unread_admin or 0) + 1

        session.add(chamado)
        session.commit()
        session.refresh(msg)

        if chamado.origem == "WhatsApp" and chamado.whatsapp_cliente:
            from api_whatsapp import send_whatsapp_text_for_interaction, send_whatsapp_media
            if media_payload:
                media_send_args = (
                    chamado.whatsapp_cliente,
                    media_payload["base64"],
                    media_payload["type"],
                    media_payload["mime"],
                    media_payload["filename"],
                    media_payload["caption"],
                    chamado.whatsapp_instance,
                    msg.id,
                )
            elif msg_text:
                whatsapp_text = f"*{user_name}*:\n{msg_text}"
                quoted = None
                if reply and reply.whatsapp_message_id:
                    quoted = {
                        "id": reply.whatsapp_message_id,
                        "remoteJid": reply.whatsapp_remote_jid or (chamado.whatsapp_cliente if "@" in str(chamado.whatsapp_cliente or "") else f"{chamado.whatsapp_cliente}@s.whatsapp.net"),
                        "fromMe": reply.usuario == user_name,
                    }
                background_tasks.add_task(send_whatsapp_text_for_interaction, msg.id, chamado.whatsapp_cliente, whatsapp_text, chamado.whatsapp_instance, quoted)

    media_send_result = None
    if media_send_args is not None:
        media_send_result = await run_in_threadpool(api_whatsapp.send_whatsapp_media, *media_send_args)
        if not media_send_result:
            with Session(engine) as session:
                failed_message = session.get(ChamadoInteracao, msg.id)
                if failed_message:
                    failed_message.whatsapp_status = "failed"
                    session.add(failed_message)
                    session.commit()

    if reopened:
        background_tasks.add_task(
            manager.broadcast,
            {
                "event": "ticket_updated",
                "ticket_id": chamado_id,
                "status": "Em Atendimento",
                "assigned_user": user_name,
            },
        )

    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "new_message",
            "chamado_id": chamado_id,
            "msg_id": msg.id,
            "usuario": user_name,
            "preview": msg_text[:80],
            "mensagem": msg_text,
            "data_hora": _display_datetime(msg.data_hora).strftime("%d/%m/%Y %H:%M:%S"),
            "is_me": True,
            "whatsapp_status": "failed" if media_send_result is False else (msg.whatsapp_status or "sent"),
        },
    )

    response_payload = {
        "ok": True,
        "message": {
            "id": msg.id,
            "usuario": user_name,
            "mensagem": msg_text,
            "responde_a_id": msg.responde_a_id,
            "responde_a_usuario": msg.responde_a_usuario,
            "responde_a_texto": msg.responde_a_texto,
            "whatsapp_status": "failed" if media_send_result is False else (msg.whatsapp_status or "sent"),
            "data_hora": _display_datetime(msg.data_hora).strftime("%d/%m/%Y %H:%M:%S"),
            "is_me": True,
            "can_edit": True,
            "can_delete": True,
        },
    }
    if media_send_result is False:
        response_payload["warning"] = "A Evolution recusou o anexo. A mensagem ficou salva na Central, mas não foi enviada ao WhatsApp."
    return response_payload


@router.put("/chat/message/{message_id}")
def edit_chat_message(message_id: int, payload: dict, request: Request, background_tasks: BackgroundTasks):
    user_name, user_role = _get_user(request)
    new_text = str(payload.get("mensagem") or "").strip()
    if not new_text:
        raise HTTPException(status_code=400, detail="Mensagem vazia")
    with Session(engine) as session:
        msg = session.get(ChamadoInteracao, message_id)
        if not msg:
            raise HTTPException(status_code=404, detail="Mensagem não encontrada")
        if msg.usuario != user_name and user_role != "admin":
            raise HTTPException(status_code=403, detail="Você só pode editar suas próprias mensagens")
        if user_role != "admin" and not _message_can_edit(msg, user_name):
            raise HTTPException(status_code=403, detail="Prazo de edição expirado")
        if msg.mensagem.lstrip().startswith('{'):
            raise HTTPException(status_code=400, detail="Anexos não podem ser editados")
        chamado = _get_ticket_for_request(session, msg.chamado_id, request)
        whatsapp_synced = True
        if chamado and chamado.origem == "WhatsApp" and chamado.whatsapp_cliente and msg.whatsapp_message_id:
            from api_whatsapp import edit_whatsapp_message
            whatsapp_synced = edit_whatsapp_message(chamado.whatsapp_cliente, msg.whatsapp_message_id, new_text, chamado.whatsapp_instance, msg.whatsapp_remote_jid)
            if False:
                raise HTTPException(status_code=502, detail="O WhatsApp não aceitou a edição desta mensagem")
        msg.mensagem = new_text
        session.add(msg)
        session.commit()
        background_tasks.add_task(manager.broadcast, {"event": "message_edited", "chamado_id": msg.chamado_id, "msg_id": message_id, "mensagem": new_text})
    return {"ok": True, "message_id": message_id, "mensagem": new_text, "whatsapp_synced": whatsapp_synced}


@router.post("/chat/message/{message_id}/favorite")
def toggle_favorite_message(message_id: int, payload: dict, request: Request):
    _ensure_favorite_schema()
    with Session(engine) as session:
        message = session.get(ChamadoInteracao, message_id)
        if not message:
            raise HTTPException(status_code=404, detail="Mensagem não encontrada")
        if "favorito" in payload:
            message.favorito = bool(payload.get("favorito"))
        else:
            message.favorito = not bool(getattr(message, "favorito", False))
        session.add(message)
        session.commit()
        return {"ok": True, "message_id": message_id, "favorito": bool(message.favorito)}


@router.post("/chat/message/{message_id}/forward")
def forward_chat_message(message_id: int, payload: dict, request: Request, background_tasks: BackgroundTasks):
    user_name, _ = _get_user(request)
    target = str(payload.get("number") or "").strip()
    target_instance = str(payload.get("instance") or "").strip()
    requested_ids = payload.get("message_ids") or [message_id]
    try:
        message_ids = list(dict.fromkeys(int(item) for item in requested_ids))[:50]
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Mensagens inválidas")
    if not target:
        raise HTTPException(status_code=400, detail="Informe o nÃºmero de destino")
    with Session(engine) as session:
        messages = [session.get(ChamadoInteracao, item_id) for item_id in message_ids]
        msg = messages[0] if messages else None
        if not messages or any(item is None for item in messages):
            raise HTTPException(status_code=404, detail="Mensagem nÃ£o encontrada")
        if any(item.chamado_id != messages[0].chamado_id for item in messages):
            raise HTTPException(status_code=400, detail="As mensagens precisam ser da mesma conversa")
        chamado = _get_ticket_for_request(session, msg.chamado_id, request)
        if not chamado or chamado.origem != "WhatsApp":
            raise HTTPException(status_code=400, detail="Mensagem sem conversa WhatsApp")
        # Quando o destinatário pertence a outra instância, o envio precisa usar
        # a instância dele, e não a instância da conversa de origem.
        whatsapp_instance = target_instance or chamado.whatsapp_instance
        if not api_whatsapp.user_can_access_instance(request, whatsapp_instance):
            raise HTTPException(status_code=403, detail="VocÃª nÃ£o tem permissÃ£o para esta conexÃ£o WhatsApp")

        def same_forward_target(value):
            value = str(value or "").strip()
            if "@g.us" in value.lower() or "@lid" in value.lower() or "@g.us" in target.lower():
                return value.lower() == target.lower()
            return api_whatsapp._normalize_contact_number(value) == api_whatsapp._normalize_contact_number(target)

        target_chamado = next(
            (candidate for candidate in session.exec(select(Chamado).where(
                Chamado.origem == "WhatsApp",
                Chamado.whatsapp_instance == whatsapp_instance,
                Chamado.status != "Resolvido",
            )).all() if same_forward_target(candidate.whatsapp_cliente)),
            None,
        )
        if not target_chamado:
            target_chamado = Chamado(
                usuario=target,
                titulo="Atendimento WhatsApp",
                categoria="WhatsApp",
                descricao="Conversa criada pelo encaminhamento de uma mensagem",
                origem="WhatsApp",
                whatsapp_cliente=target,
                whatsapp_instance=whatsapp_instance,
                empresa_atendimento_id=api_whatsapp.tenant_id_for_instance(whatsapp_instance),
                status="Em Atendimento",
                assigned_user=user_name,
                prioridade="Media",
                visivel_suporte=True,
            )
            session.add(target_chamado)
            session.flush()
        sent_count = 0
        forwarded_local_ids = []
        for item in messages:
            forwarded_text = str(item.mensagem or "")
            media_sent = False
            media = None
            media_candidate = forwarded_text.strip()
            for _ in range(2):
                if not media_candidate.startswith(("{", '"')):
                    break
                try:
                    decoded = json.loads(media_candidate)
                except (TypeError, ValueError):
                    break
                if isinstance(decoded, dict):
                    media = decoded
                    break
                if not isinstance(decoded, str):
                    break
                media_candidate = decoded.strip()
            if isinstance(media, dict) and media.get("__wa_media__") and (media.get("url") or media.get("base64")):
                media_url = str(media.get("url") or "")
                media_name = os.path.basename(media_url.split("?", 1)[0].rstrip("/"))
                media_root = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "public_html", "uploads", "whatsapp_media"))
                media_path = os.path.normpath(os.path.join(media_root, media_name))
                allowed_dir = media_root
                media_base64 = str(media.get("base64") or "")
                if not media_base64 and media_name and media_path.startswith(allowed_dir + os.sep) and os.path.isfile(media_path):
                    with open(media_path, "rb") as media_file:
                        media_base64 = base64.b64encode(media_file.read()).decode("ascii")
                if media_base64:
                    media_sent = api_whatsapp.send_whatsapp_media(
                        target,
                        media_base64,
                        str(media.get("type") or "document"),
                        str(media.get("mime") or "application/octet-stream"),
                        str(media.get("filename") or "arquivo"),
                        str(media.get("caption") or ""),
                        whatsapp_instance,
                    )
            if media:
                sent = media_sent
            else:
                sent = api_whatsapp.send_whatsapp_text(
                target,
                f"*Mensagem encaminhada por {user_name}:*\n{forwarded_text if not media else '[Mídia encaminhada pela Central]'}",
                whatsapp_instance,
                )
            if sent:
                sent_count += 1
                local_message = forwarded_text if media else f"*Mensagem encaminhada por {user_name}:*\n{forwarded_text}"
                local_interaction = ChamadoInteracao(
                    chamado_id=target_chamado.id,
                    usuario=user_name,
                    mensagem=local_message,
                    whatsapp_status="sent",
                )
                session.add(local_interaction)
                session.flush()
                forwarded_local_ids.append(local_interaction.id)
        session.commit()
        if forwarded_local_ids:
            background_tasks.add_task(
                manager.broadcast,
                {
                    "event": "new_message",
                    "chamado_id": target_chamado.id,
                    "msg_id": forwarded_local_ids[-1],
                    "usuario": user_name,
                    "is_me": True,
                    "whatsapp_instance": whatsapp_instance,
                },
            )
    success = sent_count == len(messages)
    return {
        "ok": success,
        "number": target,
        "count": len(messages),
        "sent_count": sent_count,
        "detail": "Mensagem encaminhada." if success else f"A conexão do WhatsApp recusou o envio ({sent_count}/{len(messages)} enviada(s)).",
    }


@router.delete("/chat/message/{message_id}")
def delete_chat_message(message_id: int, request: Request, background_tasks: BackgroundTasks):
    user_name, user_role = _get_user(request)
    with Session(engine) as session:
        msg = session.get(ChamadoInteracao, message_id)
        if not msg:
            raise HTTPException(status_code=404, detail="Mensagem não encontrada")
        if msg.usuario != user_name and user_role != "admin":
            raise HTTPException(status_code=403, detail="Você só pode excluir suas próprias mensagens")
        if not _message_can_delete(msg, user_name, user_role):
            raise HTTPException(status_code=403, detail="Prazo de exclusão expirado")
        chamado_id = msg.chamado_id
        msg.mensagem = "[Mensagem excluída]"
        session.add(msg)
        session.commit()
        background_tasks.add_task(manager.broadcast, {"event": "message_deleted", "chamado_id": chamado_id, "msg_id": message_id})
    return {"ok": True, "message_id": message_id}


# ── POST /api/tickets/chat/mark_read?chamado_id=X ─────────────────────────────
@router.post("/chat/mark_read")
def mark_chat_read(chamado_id: int, request: Request):
    _, user_role = _get_user(request)
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, chamado_id, request)
        if chamado:
            # A Central de Atendimento usa unread_admin para todos os perfis
            # autorizados; zerar ambos mantém o contador consistente após abrir.
            chamado.unread_admin = 0
            chamado.unread_user = 0
            session.commit()
    return {"ok": True}


@router.post("/chat/mark_unread")
def mark_chat_unread(chamado_id: int, request: Request):
    """Retorna a conversa para a fila de mensagens pendentes."""
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, chamado_id, request)
        if not chamado:
            raise HTTPException(status_code=404, detail="Atendimento não encontrado")
        chamado.unread_admin = max(1, int(chamado.unread_admin or 0))
        session.add(chamado)
        session.commit()
    return {"ok": True, "chamado_id": chamado_id}


# ── GET /api/tickets/chat/get_typing?chamado_id=X ────────────────────────────
@router.get("/chat/get_typing")
def get_typing(chamado_id: int, request: Request):
    _ensure_typing_schema()
    user_name, _ = _get_user(request)
    now = datetime.now().timestamp()
    store = _typing_store.get(chamado_id, {})
    # Usuários que digitaram nos últimos 4 segundos (excluindo o próprio usuário)
    active = [u for u, ts in store.items() if now - ts < 4 and u != user_name]
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, chamado_id, request)
        if chamado and chamado.whatsapp_typing_until and chamado.whatsapp_typing_until > datetime.now():
            active.append("Cliente")
            return {"typing": active, "media": bool(chamado.whatsapp_typing_media)}
    return {"typing": active, "media": False}


# ── POST /api/tickets/chat/typing?chamado_id=X ───────────────────────────────
@router.post("/chat/typing")
def set_typing(chamado_id: int, request: Request):
    user_name, _ = _get_user(request)
    if chamado_id not in _typing_store:
        _typing_store[chamado_id] = {}
    _typing_store[chamado_id][user_name] = datetime.now().timestamp()
    return {"ok": True}


# ── Endpoints legados com path param (mantidos para compatibilidade) ───────────
@router.get("/chat/{chamado_id}")
def get_chat_legacy(chamado_id: int, request: Request):
    _ensure_typing_schema()
    user_name, user_role = _get_user(request)
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, chamado_id, request)
        if not chamado:
            raise HTTPException(status_code=404)
        _check_whatsapp_instance_access(request, chamado)
        if user_role == "admin":
            chamado.unread_admin = 0
        else:
            chamado.unread_user = 0
        session.commit()
        msgs = session.exec(
            select(ChamadoInteracao)
            .where(ChamadoInteracao.chamado_id == chamado_id)
            .order_by(ChamadoInteracao.data_hora)
        ).all()
        _sync_group_history_name(session, chamado, msgs)
        seen_whatsapp_ids = set()
        unique_msgs = []
        for message in msgs:
            external_id = str(message.whatsapp_message_id or '').strip()
            if external_id and external_id in seen_whatsapp_ids:
                continue
            if external_id:
                seen_whatsapp_ids.add(external_id)
            unique_msgs.append(message)
        return [
            {
                "id": m.id,
                "usuario": m.usuario,
                "mensagem": m.mensagem,
                "responde_a_id": m.responde_a_id,
                "responde_a_usuario": m.responde_a_usuario,
                "responde_a_texto": m.responde_a_texto,
                "whatsapp_message_id": m.whatsapp_message_id,
                "whatsapp_remote_jid": m.whatsapp_remote_jid,
                "reacao": m.reacao,
                "data_hora": _display_datetime(m.data_hora).strftime("%d/%m %H:%M"),
                "is_me": m.usuario == user_name,
                "can_edit": _message_can_edit(m, user_name),
                "can_delete": _message_can_delete(m, user_name, user_role),
                "whatsapp_status": m.whatsapp_status or "sent",
            }
            for m in unique_msgs
        ]


@router.post("/chat/{chamado_id}")
async def post_chat(chamado_id: int, request: Request, background_tasks: BackgroundTasks):
    user_name, user_role = _get_user(request)
    data = await request.json()
    msg_text = data.get("mensagem", "").strip()
    if not msg_text:
        raise HTTPException(status_code=400, detail="Mensagem vazia")

    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, chamado_id, request)
        if not chamado:
            raise HTTPException(status_code=404)
        _check_whatsapp_instance_access(request, chamado)

        msg = ChamadoInteracao(chamado_id=chamado_id, usuario=user_name, mensagem=msg_text)
        session.add(msg)

        # Respostas enviadas pelo atendimento WhatsApp não são mensagens
        # recebidas. Nunca marque a própria fila como não lida ao responder.
        if chamado.origem == "WhatsApp":
            chamado.unread_admin = 0
        elif user_role == "admin":
            chamado.unread_user = (chamado.unread_user or 0) + 1
        else:
            chamado.unread_admin = (chamado.unread_admin or 0) + 1

        session.commit()
        session.refresh(msg)
        msg_id = msg.id

        if chamado.origem == "WhatsApp" and chamado.whatsapp_cliente:
            from api_whatsapp import send_whatsapp_text
            background_tasks.add_task(send_whatsapp_text, chamado.whatsapp_cliente, msg_text, chamado.whatsapp_instance)

    background_tasks.add_task(
        manager.broadcast,
        {
            "event": "new_message",
            "chamado_id": chamado_id,
            "msg_id": msg_id,
            "usuario": user_name,
            "preview": msg_text[:80],
        }
    )
    return {"success": True, "msg_id": msg_id}


# ─── Avaliação NPS ───────────────────────────────────────────────────────────

@router.post("/avaliar/{chamado_id}")
async def avaliar_ticket(chamado_id: int, request: Request):
    user_name, _ = _get_user(request)
    data = await request.json()
    estrelas = int(data.get("estrelas", 0))
    comentario = data.get("comentario", "")

    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, chamado_id, request)
        if not chamado or chamado.usuario != user_name:
            raise HTTPException(status_code=403, detail="Não autorizado")
        chamado.avaliacao_estrelas = estrelas
        chamado.avaliacao_comentario = comentario
        session.commit()
    return {"success": True}


# ─── CRUD Atalhos (admin) ────────────────────────────────────────────────────

@router.post("/atalhos")
async def create_atalho(request: Request):
    _, user_role = _get_user(request)
    if user_role != "admin":
        raise HTTPException(status_code=403)
    data = await request.json()
    with Session(engine) as session:
        ap = TipoProblema(
            icone=data.get("icone", "🛠️"),
            label=data.get("label", "Problema"),
            titulo_padrao=data.get("titulo_padrao", ""),
            categoria=data.get("categoria", "Outros"),
            prioridade_padrao=data.get("prioridade_padrao", "Media"),
            sla_horas=int(data.get("sla_horas", 24)),
        )
        session.add(ap)
        session.commit()
        session.refresh(ap)
        return {"success": True, "id": ap.id}


@router.put("/atalhos/{atalho_id}")
async def update_atalho(atalho_id: int, request: Request):
    _, user_role = _get_user(request)
    if user_role != "admin":
        raise HTTPException(status_code=403)
    data = await request.json()
    with Session(engine) as session:
        ap = session.get(TipoProblema, atalho_id)
        if not ap:
            raise HTTPException(status_code=404)
        for k, v in data.items():
            if hasattr(ap, k):
                setattr(ap, k, v)
        session.commit()
    return {"success": True}


@router.delete("/atalhos/{atalho_id}")
def delete_atalho(atalho_id: int, request: Request):
    _, user_role = _get_user(request)
    if user_role != "admin":
        raise HTTPException(status_code=403)
    with Session(engine) as session:
        ap = session.get(TipoProblema, atalho_id)
        if ap:
            session.delete(ap)
            session.commit()
    return {"success": True}


# ─── Obter ticket por id ─────────────────────────────────────────────────────

@router.get("/{ticket_id}")
def get_ticket(ticket_id: int, request: Request):
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, ticket_id, request)
        if not chamado:
            raise HTTPException(status_code=404)
        return chamado.dict()

# ─── Melhorias Fase 2 ────────────────────────────────────────────────────────

@router.post("/reabrir")
async def reabrir_ticket(request: Request, background_tasks: BackgroundTasks, id: int = Form(...)):
    user_name, user_role = _get_user(request)
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, id, request)
        if not chamado: return RedirectResponse(url="/chamados?error=not_found", status_code=303)
        # Permite reabrir: admin, dono do chamado, ou operador de atendimento/suporte
        allowed = user_role == "admin" or chamado.usuario == user_name
        if not allowed:
            try:
                raw_perms = json.loads(get_signed_cookie(request, "user_perms", "[]") or "[]")
                from auth_utils import normalize_permissions
                perms = normalize_permissions(raw_perms)
                allowed = "Atendimento" in perms or "Suporte" in perms
            except Exception:
                pass
        if not allowed:
            return RedirectResponse(url="/chamados?error=denied", status_code=303)
            
        chamado.status = "Aberto"
        # Se quem reabriu é um operador (não o cliente dono do chamado),
        # assume o atendimento automaticamente
        if user_name != chamado.usuario:
            chamado.assigned_user = user_name
        else:
            chamado.assigned_user = None
        session.add(chamado)
        session.commit()
        
        background_tasks.add_task(
            manager.broadcast,
            {"event": "ticket_updated", "ticket_id": id, "status": "Aberto"}
        )
        return RedirectResponse(url=f"/chamados?success=Chamado+reaberto!", status_code=303)

@router.post("/avaliar_nps")
async def avaliar_nps(request: Request, background_tasks: BackgroundTasks, id: int = Form(...), estrelas: int = Form(...), comentario: str = Form("")):
    user_name, _ = _get_user(request)
    with Session(engine) as session:
        chamado = _get_ticket_for_request(session, id, request)
        if not chamado: return RedirectResponse(url="/chamados?error=not_found", status_code=303)
        if chamado.usuario != user_name:
            return RedirectResponse(url="/chamados?error=denied", status_code=303)
            
        chamado.avaliacao_estrelas = estrelas
        chamado.avaliacao_comentario = comentario
        session.add(chamado)
        session.commit()
        
        return RedirectResponse(url=f"/chamados?success=Avaliacao+salva!", status_code=303)
