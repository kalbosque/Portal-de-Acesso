from database import engine
from sqlalchemy import text

with engine.begin() as conn:
    chamado = conn.execute(text("SELECT id, usuario, titulo, status, data_abertura, unread_admin, whatsapp_cliente, whatsapp_instance FROM chamados WHERE id = 274")).first()
    print("CHAMADO 274:", chamado)

    print("\nINTERACOES 274:")
    interacoes = conn.execute(text("SELECT id, usuario, mensagem, data_hora, whatsapp_message_id FROM chamados_interacoes WHERE chamado_id = 274 ORDER BY id DESC LIMIT 5")).fetchall()
    for i in interacoes:
        print(f"  id={i[0]} usuario={i[1]} msg={i[2][:30]} data_hora={i[3]} msg_id={i[4]}")
