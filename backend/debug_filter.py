from auth_utils import sign_value
from fastapi import Request
import json
from sqlmodel import Session, select, desc
from database import engine
from models import Chamado
from api_whatsapp import _is_reception_role, _can_manage_atendimento, user_can_access_instance, get_whatsapp_config

c_uid = sign_value("24")
c_uname = sign_value("atual")
c_urole = sign_value("cliente_atendimento")
c_tid = sign_value("1")
c_perms = sign_value(json.dumps(["Atendimento"]))

cookie_hdr = f"user_id={c_uid}; user_name={c_uname}; user_role={c_urole}; atendimento_tenant_id={c_tid}; user_perms={c_perms}"
req = Request({"type": "http", "method": "GET", "path": "/api/whatsapp/chats", "headers": [(b"cookie", cookie_hdr.encode("latin1"))]})

user_name = "atual"
user_role = "cliente_atendimento"
print("is_reception:", _is_reception_role(user_role))
print("can_manage:", _can_manage_atendimento(req, user_role))

with Session(engine) as session:
    stmt = select(Chamado).where(Chamado.origem == "WhatsApp")
    all_wp = session.exec(stmt).all()
    print("Total Chamados WhatsApp no banco:", len(all_wp))
    
    # Check filter:
    if _is_reception_role(user_role):
        stmt = stmt.where(Chamado.assigned_user == None, Chamado.status != "Resolvido")
    elif not _can_manage_atendimento(req, user_role):
        stmt = stmt.where(
            (Chamado.assigned_user == user_name) | 
            ((Chamado.assigned_user == None) & (Chamado.status != "Resolvido"))
        )
    filtered = session.exec(stmt).all()
    print("Apos filtro de role/assigned:", len(filtered))
    
    # Check user_can_access_instance:
    allowed_inst = []
    denied_inst = []
    for c in filtered:
        can = user_can_access_instance(req, c.whatsapp_instance)
        if can:
            allowed_inst.append(c)
        else:
            denied_inst.append((c.id, c.whatsapp_instance, c.empresa_atendimento_id))
    print("Apos user_can_access_instance:", len(allowed_inst))
    if denied_inst:
        print("Primeiros 5 negados por user_can_access_instance:", denied_inst[:5])
