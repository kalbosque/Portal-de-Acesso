import os
import sys

from database import engine
from sqlmodel import Session, select
from models import ChamadoInteracao, Chamado

with Session(engine) as session:
    print("Checking last 10 interactions...")
    interactions = session.exec(select(ChamadoInteracao).order_by(ChamadoInteracao.id.desc()).limit(10)).all()
    for inter in interactions:
        print(f"ID: {inter.id} | Chamado: {inter.chamado_id} | Usuario: {inter.usuario} | WhatsAppMsgId: {inter.whatsapp_message_id} | Data: {inter.data_hora} | Msg: {inter.mensagem[:40] if inter.mensagem else ''}")

    print("\nChecking if 3EB0380248D01D9D2B40D4 exists...")
    found = session.exec(select(ChamadoInteracao).where(ChamadoInteracao.whatsapp_message_id.like('%3EB0380248D01D9D2B40D4%'))).all()
    print(f"Found with 3EB0380248D01D9D2B40D4: {len(found)}")
    for f in found:
        print(f"ID: {f.id}, Chamado: {f.chamado_id}, Msg: {f.mensagem}")
