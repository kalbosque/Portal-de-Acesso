from database import engine
from sqlalchemy import text

with engine.begin() as conn:
    try:
        rows = conn.execute(text("SELECT instance_name, last_synced_at FROM whatsapp_message_sync_state")).fetchall()
        print("SYNC STATE ROWS:")
        for r in rows:
            print(f"  instance={r[0]}, last_synced_at={r[1]}")
    except Exception as e:
        print("Error reading sync state:", e)

    recent_interactions = conn.execute(text(
        "SELECT id, chamado_id, usuario, data_hora, whatsapp_message_id "
        "FROM chamados_interacoes "
        "ORDER BY id DESC LIMIT 10"
    )).fetchall()
    print("\nRECENT INTERACTIONS:")
    for r in recent_interactions:
        print(f"  id={r[0]}, ticket={r[1]}, user={r[2]}, data_hora={r[3]}, msg_id={r[4]}")
