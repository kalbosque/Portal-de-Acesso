import os, sys
from database import engine
from sqlmodel import Session, select
from models import ChamadoInteracao

with Session(engine) as s:
    for mid in [5422, 5423, 5424, 5425, 5426]:
        m = s.get(ChamadoInteracao, mid)
        if m:
            print(f"ID {m.id}: Chamado={m.chamado_id}, User={m.usuario}, remote_jid={m.whatsapp_remote_jid}, MsgId={m.whatsapp_message_id}, Msg={m.mensagem}")
