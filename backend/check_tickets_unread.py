from database import engine
from sqlalchemy import text
from datetime import datetime, timezone, timedelta

with engine.begin() as conn:
    # Busca chamados abertos recentemente onde a última interação é de antes de hoje (13/11)
    rows = conn.execute(text("""
        SELECT c.id, c.usuario, c.status, c.unread_admin, c.data_abertura,
               MAX(ci.data_hora) as max_interacao
        FROM chamados c
        LEFT JOIN chamados_interacoes ci ON ci.chamado_id = c.id
        WHERE c.origem = 'WhatsApp'
        GROUP BY c.id, c.usuario, c.status, c.unread_admin, c.data_abertura
        ORDER BY c.id DESC
        LIMIT 15
    """)).fetchall()

    print("ULTIMOS 15 CHAMADOS WHATSAPP:")
    for r in rows:
        print(f"ID: {r[0]} | User: {r[1]} | Status: {r[2]} | Unread: {r[3]} | Abertura: {r[4]} | UltimaMsg: {r[5]}")
