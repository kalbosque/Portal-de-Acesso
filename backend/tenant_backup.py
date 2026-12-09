"""Exportação individual de dados de uma empresa de Atendimento."""

import json
import os
import re
import shutil
import zipfile
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlmodel import Session

from database import engine


BASE_DIR = Path(__file__).resolve().parent
UPLOAD_DIR = BASE_DIR / "public_html" / "uploads"
BACKUP_DIR = BASE_DIR / "public_html" / "backups" / "empresas"
UPLOAD_REFERENCE_RE = re.compile(r"(?:^|[\"'\s(])/?uploads/([^?\"'\s)]+)")


def _json_default(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, bytes):
        return value.hex()
    return str(value)


def _rows(session: Session, sql: str, **params: Any) -> list[dict[str, Any]]:
    return [dict(row) for row in session.exec(text(sql).bindparams(**params)).mappings().all()]


def _collect_upload_references(value: Any, references: set[str]) -> None:
    if isinstance(value, dict):
        for item in value.values():
            _collect_upload_references(item, references)
    elif isinstance(value, (list, tuple)):
        for item in value:
            _collect_upload_references(item, references)
    elif isinstance(value, str):
        for match in UPLOAD_REFERENCE_RE.finditer(value):
            relative = os.path.normpath(match.group(1)).replace("\\", "/")
            if relative and not relative.startswith("../") and relative != "..":
                references.add(relative)


def _add_related_files(archive: zipfile.ZipFile, rows_by_table: dict[str, list[dict[str, Any]]], references: set[str]) -> list[str]:
    for rows in rows_by_table.values():
        for row in rows:
            _collect_upload_references(row, references)

    added: list[str] = []
    upload_root = UPLOAD_DIR.resolve()
    for relative in sorted(references):
        source = (UPLOAD_DIR / relative).resolve()
        try:
            source.relative_to(upload_root)
        except ValueError:
            continue
        if source.is_file():
            archive_name = f"uploads/{relative}"
            # JPG/PNG/WebP já são compactados; recomprimir esses arquivos só aumenta
            # o tempo de geração sem reduzir significativamente o ZIP.
            archive.write(source, archive_name, compress_type=zipfile.ZIP_STORED)
            added.append(relative)
    return added


def export_company(company_id: int) -> Path:
    """Cria um ZIP individual sem interromper os demais tenants."""
    with Session(engine) as session:
        company = _rows(
            session,
            "SELECT * FROM empresas_atendimento WHERE id = :company_id",
            company_id=company_id,
        )
        if not company:
            raise ValueError("Empresa não encontrada")

        users = _rows(session, """
            SELECT u.* FROM usuarios u
            JOIN usuarios_empresas_atendimento ue ON ue.usuario_id = u.id
            WHERE ue.empresa_atendimento_id = :company_id
        """, company_id=company_id)
        user_ids = [int(row["id"]) for row in users if row.get("id") is not None]

        rows_by_table: dict[str, list[dict[str, Any]]] = {
            "empresas_atendimento": company,
            "planos_atendimento": _rows(session, """
                SELECT p.* FROM planos_atendimento p
                JOIN empresas_atendimento e ON e.plano_id = p.id
                WHERE e.id = :company_id
            """, company_id=company_id),
            "usuarios": users,
            "usuarios_empresas_atendimento": _rows(session, """
                SELECT * FROM usuarios_empresas_atendimento
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
            "setores_atendimento": _rows(session, """
                SELECT * FROM setores_atendimento
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
            "instancias_whatsapp_tenant": _rows(session, """
                SELECT * FROM instancias_whatsapp_tenant
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
            "chamados": _rows(session, """
                SELECT * FROM chamados
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
            "contatos_whatsapp": _rows(session, """
                SELECT * FROM contatos_whatsapp
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
            "atendimento_agendamentos": _rows(session, """
                SELECT * FROM atendimento_agendamentos
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
            "whatsapp_mensagens_agendadas": _rows(session, """
                SELECT * FROM whatsapp_mensagens_agendadas
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
            "atendimento_agenda_config": _rows(session, """
                SELECT * FROM atendimento_agenda_config
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
            "status_empresa": _rows(session, """
                SELECT * FROM status_empresa
                WHERE empresa_atendimento_id = :company_id
            """, company_id=company_id),
        }

        if user_ids:
            placeholders = ", ".join(f":user_{index}" for index in range(len(user_ids)))
            params = {f"user_{index}": value for index, value in enumerate(user_ids)}
            params["company_id"] = company_id
            rows_by_table["usuarios_setores_atendimento"] = _rows(session, f"""
                SELECT us.* FROM usuarios_setores_atendimento us
                JOIN setores_atendimento s ON s.id = us.setor_id
                WHERE s.empresa_atendimento_id = :company_id
                  AND us.usuario_id IN ({placeholders})
            """, **params)
        else:
            rows_by_table["usuarios_setores_atendimento"] = []

        chamado_ids = [int(row["id"]) for row in rows_by_table["chamados"] if row.get("id") is not None]
        if chamado_ids:
            placeholders = ", ".join(f":ticket_{index}" for index in range(len(chamado_ids)))
            params = {f"ticket_{index}": value for index, value in enumerate(chamado_ids)}
            rows_by_table["chamados_interacoes"] = _rows(session, f"""
                SELECT * FROM chamados_interacoes
                WHERE chamado_id IN ({placeholders})
            """, **params)
        else:
            rows_by_table["chamados_interacoes"] = []

        instance_names = [str(row["instance_name"]) for row in rows_by_table["instancias_whatsapp_tenant"] if row.get("instance_name")]
        if instance_names:
            rows_by_table["instancias_setores_atendimento"] = _rows(session, """
                SELECT iset.* FROM instancias_setores_atendimento iset
                JOIN instancias_whatsapp_tenant i ON i.id = iset.instancia_id
                WHERE i.empresa_atendimento_id = :company_id
            """, company_id=company_id)
        else:
            rows_by_table["instancias_setores_atendimento"] = []

    created_at = datetime.now().strftime("%Y%m%d_%H%M%S")
    company_slug = re.sub(r"[^a-z0-9]+", "-", str(company[0].get("nome") or "empresa").lower()).strip("-") or "empresa"
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)
    output_path = BACKUP_DIR / f"empresa_{company_id}_{company_slug}_{created_at}.zip"
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
        archive.writestr("data.json", json.dumps({
            "format": "central-atendimento-tenant-v1",
            "created_at": datetime.now().isoformat(),
            "company_id": company_id,
            "tables": rows_by_table,
        }, ensure_ascii=False, default=_json_default, indent=2))
        files = _add_related_files(archive, rows_by_table, set())
        archive.writestr("manifest.json", json.dumps({
            "format": "central-atendimento-tenant-v1",
            "company_id": company_id,
            "created_at": datetime.now().isoformat(),
            "tables": {name: len(rows) for name, rows in rows_by_table.items()},
            "files": files,
            "restore": "Mesclagem segura: adiciona somente dados ausentes e não apaga dados atuais.",
        }, ensure_ascii=False, indent=2))
    return output_path


def merge_company_backup(archive_path: str | Path, company_id: int | None = None) -> dict[str, Any]:
    """Mescla apenas dados ausentes, sem apagar registros atuais da empresa."""
    archive_path = Path(archive_path)
    if not archive_path.is_file():
        raise ValueError("Arquivo de backup não encontrado")
    with zipfile.ZipFile(archive_path) as archive:
        try:
            data = json.loads(archive.read("data.json"))
        except (KeyError, json.JSONDecodeError) as exc:
            raise ValueError("Backup inválido: data.json não encontrado") from exc
        if data.get("format") != "central-atendimento-tenant-v1":
            raise ValueError("Formato de backup incompatível")
        backup_company_id = int(data.get("company_id"))
        if company_id is None:
            company_id = backup_company_id
        if backup_company_id != int(company_id):
            raise ValueError("Este backup pertence a outra empresa")
        tables = data.get("tables") or {}
        upload_root = UPLOAD_DIR.resolve()
        restored_files = 0
        for member in archive.namelist():
            if not member.startswith("uploads/") or member.endswith("/"):
                continue
            destination = (UPLOAD_DIR / member.removeprefix("uploads/")).resolve()
            try:
                destination.relative_to(upload_root)
            except ValueError as exc:
                raise ValueError("Backup contém caminho de arquivo inválido") from exc
            if destination.exists():
                continue
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, destination.open("wb") as target:
                shutil.copyfileobj(source, target)
            restored_files += 1

    with Session(engine) as session:
        company = session.exec(text(
            "SELECT id FROM empresas_atendimento WHERE id = :company_id"
        ).bindparams(company_id=company_id)).first()
        total_companies = session.exec(text("SELECT count(*) FROM empresas_atendimento")).one()[0]
        if not company and total_companies:
            raise ValueError("Empresa de destino não encontrada")
        order = [
            "planos_atendimento", "usuarios", "empresas_atendimento",
            "setores_atendimento", "instancias_whatsapp_tenant",
            "usuarios_empresas_atendimento", "usuarios_setores_atendimento",
            "instancias_setores_atendimento", "chamados", "chamados_interacoes",
            "contatos_whatsapp", "atendimento_agendamentos",
            "whatsapp_mensagens_agendadas", "atendimento_agenda_config", "status_empresa",
        ]
        counts = {table: _insert_restore_rows(session, table, tables.get(table, [])) for table in order}
        session.commit()
    return {"company_id": company_id, "inserted": counts, "files": restored_files}


def _restore_value(value: Any) -> Any:
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return value


def _insert_restore_rows(session: Session, table: str, rows: list[dict[str, Any]]) -> int:
    if table not in {
        "planos_atendimento", "usuarios", "empresas_atendimento", "setores_atendimento",
        "instancias_whatsapp_tenant", "usuarios_empresas_atendimento",
        "usuarios_setores_atendimento", "instancias_setores_atendimento", "chamados",
        "chamados_interacoes", "contatos_whatsapp", "atendimento_agendamentos",
        "whatsapp_mensagens_agendadas", "atendimento_agenda_config", "status_empresa",
    }:
        return 0
    columns = {
        row[0]: row[1]
        for row in session.exec(text("""
            SELECT column_name, data_type FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = :table
        """).bindparams(table=table)).all()
    }
    inserted = 0
    for raw in rows:
        row = {key: _restore_value(value) for key, value in raw.items() if key in columns}
        if not row:
            continue
        names = list(row)
        quoted_names = ", ".join(f'"{name}"' for name in names)
        placeholders = ", ".join(f":restore_{index}" for index in range(len(names)))
        casts = [
            f"CAST(:restore_{index} AS {columns[name]})" if columns[name] in {"json", "jsonb"}
            else f":restore_{index}"
            for index, name in enumerate(names)
        ]
        params = {f"restore_{index}": row[name] for index, name in enumerate(names)}
        result = session.exec(text(
            f'INSERT INTO "{table}" ({quoted_names}) VALUES ({", ".join(casts)}) ON CONFLICT DO NOTHING'
        ).bindparams(**params))
        inserted += result.rowcount or 0
    return inserted
