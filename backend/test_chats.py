from auth_utils import sign_value
from fastapi import Request
from api_whatsapp import get_whatsapp_chats
import json

c_uid = sign_value("24")
c_uname = sign_value("atual")
c_urole = sign_value("cliente_atendimento")
c_tid = sign_value("1")
c_perms = sign_value(json.dumps(["Atendimento"]))

cookie_hdr = f"user_id={c_uid}; user_name={c_uname}; user_role={c_urole}; atendimento_tenant_id={c_tid}; user_perms={c_perms}"
req = Request({"type": "http", "method": "GET", "path": "/api/whatsapp/chats", "headers": [(b"cookie", cookie_hdr.encode("latin1"))]})
res = get_whatsapp_chats(req)
print(f"TOTAL CHATS RETORNADOS PARA ATUAL: {len(res)}")
for c in res[:10]:
    print(f"  ID:{c['id']} | Nome:{c['usuario']} | Num:{c['whatsapp_cliente']} | Inst:{c['whatsapp_instance']} | Status:{c['status']}")
