import os
import sys

from database import engine
from sqlmodel import Session, select
from models import Chamado

with Session(engine) as s:
    cols = [c.name for c in Chamado.__table__.columns]
    print(f"Chamado columns: {cols}")
    for cid in [278, 280]:
        c = s.get(Chamado, cid)
        if c:
            print(f"Chamado {c.id}:")
            for col in cols:
                print(f"  {col}: {getattr(c, col)}")
