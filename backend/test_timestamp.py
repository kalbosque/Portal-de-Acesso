from api_whatsapp import _whatsapp_message_datetime
from datetime import datetime, timezone
import time

# O WhatsApp costuma enviar messageTimestamp como int de segundos unix UTC (ex: 1731518000)
# Vamos ver o que datetime.now(timezone.utc) retorna vs datetime.now():
now_utc = datetime.now(timezone.utc)
now_naive = datetime.now()
print("now_utc:", now_utc)
print("now_naive:", now_naive)
print("time.time():", time.time())

# Se vier timestamp de agora da Evolution:
ts_now = time.time()
dt_parsed = _whatsapp_message_datetime(ts_now)
print("dt_parsed:", dt_parsed, "tzinfo:", dt_parsed.tzinfo)

diff = (now_utc - dt_parsed).total_seconds()
print("diff seconds:", diff)

# E se o banco ou a interacao tiver salvo com outro fuso?
# Vamos ver as ultimas interacoes e mensagens no banco:
from database import engine
from sqlalchemy import text

with engine.begin() as conn:
    rows = conn.execute(text("SELECT id, data_hora, data_hora AT TIME ZONE 'UTC' FROM chamados_interacoes ORDER BY id DESC LIMIT 5")).fetchall()
    print("\nUltimas interacoes no banco:")
    for r in rows:
        print(r)
