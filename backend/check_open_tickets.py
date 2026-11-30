from database import engine
from sqlalchemy import text
from datetime import datetime, timezone

with engine.begin() as conn:
    rows = conn.execute(text("""
        SELECT c.id, c.usuario, c.status, c.unread_admin, c.data_abertura,
               MAX(ci.data_hora) as ultima_msg
        FROM chamados c
        LEFT JOIN chamados_interacoes ci ON ci.chamado_id = c.id
        WHERE c.origem = 'WhatsApp' AND c.status != 'Resolvido'
        GROUP BY c.id, c.usuario, c.status, c.unread_admin, c.data_abertura
        ORDER BY c.id DESC
    """)).fetchall()

    print(f"Total de chamados abertos: {len(rows)}")
    for r in rows:
        print(f"ID={r[0]} | User={r[1]} | Unread={r[3]} | Abertura={r[4]} | UltimaMsg={r[5]}")
