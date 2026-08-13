import csv
import datetime as dt
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


DESKTOP = Path(r"C:\Users\perdo\OneDrive\Desktop")
SOURCES = [
    DESKTOP / "01Punch-26-07.XLS",
    DESKTOP / "Registros de asistencia(Empleados-4).txt",
    DESKTOP / "Registros de asistencia(Empleados-5).txt",
    DESKTOP / "Registros de asistencia(Empleados-6).txt",
]


def parse_txt(path):
    rows = []
    with path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f, delimiter="\t")
        for row in reader:
            if not row.get("ID.") or not row.get("Tiempo"):
                continue
            stamp = dt.datetime.strptime(row["Tiempo"].strip(), "%Y-%m-%d     %H:%M:%S")
            rows.append(
                {
                    "employee_id": str(row["ID."]).strip(),
                    "name": str(row["Nombre"]).strip(),
                    "timestamp": stamp.isoformat(sep=" "),
                    "source": path.name,
                }
            )
    return rows


def cell_values(row, ns):
    values = []
    col = 1
    for cell in row.findall("ss:Cell", ns):
        idx = cell.attrib.get(f"{{{ns['ss']}}}Index")
        if idx:
            target = int(idx)
            while col < target:
                values.append("")
                col += 1
        data = cell.find("ss:Data", ns)
        values.append(data.text if data is not None and data.text is not None else "")
        col += 1
    return values


def parse_xml_xls(path):
    text = path.read_text(encoding="utf-8-sig")
    root = ET.fromstring(text)
    ns = {"ss": "urn:schemas-microsoft-com:office:spreadsheet"}
    rows = []
    for row in root.findall(".//ss:Worksheet/ss:Table/ss:Row", ns):
        rows.append(cell_values(row, ns))

    out = []
    current = None
    for i, values in enumerate(rows):
        joined = " ".join(v for v in values if v).strip()
        if joined.startswith("ID:"):
            match = re.search(r"ID:(\d+)\s+Nombre:(.*?)\s+Dpto:", joined, re.I)
            if match:
                current = {
                    "employee_id": str(int(match.group(1))),
                    "name": match.group(2).strip() or "(sin nombre)",
                }
            continue
        if not current:
            continue
        non_empty = [v for v in values if str(v).strip()]
        if not non_empty:
            continue
        if all(re.fullmatch(r"\d+", str(v).strip()) for v in non_empty):
            continue
        has_time = any(re.search(r"\b\d{1,2}:\d{2}(?::\d{2})?\b", str(v)) for v in values)
        if not has_time:
            continue
        for day, raw in enumerate(values[:31], start=1):
            for t in re.findall(r"\b\d{1,2}:\d{2}(?::\d{2})?\b", str(raw)):
                parts = [int(x) for x in t.split(":")]
                while len(parts) < 3:
                    parts.append(0)
                stamp = dt.datetime(2026, 7, day, parts[0], parts[1], parts[2])
                out.append(
                    {
                        "employee_id": current["employee_id"],
                        "name": current["name"],
                        "timestamp": stamp.isoformat(sep=" "),
                        "source": path.name,
                    }
                )
    return out


def expected_slots(date):
    wd = date.weekday()
    if wd < 5:
        return [
            ("Entrada manana", "entrada", dt.time(8, 30)),
            ("Salida mediodia", "salida", dt.time(12, 0)),
            ("Entrada tarde", "entrada", dt.time(14, 0)),
            ("Salida tarde", "salida", dt.time(18, 30)),
        ]
    if wd == 5:
        return [
            ("Entrada sabado", "entrada", dt.time(9, 0)),
            ("Salida sabado", "salida", dt.time(13, 0)),
        ]
    return []


def slot_for_window(mark, slots, used):
    minutes = mark.hour * 60 + mark.minute
    names = [s[0] for s in slots]
    if len(slots) == 4:
        candidates = []
        if 6 * 60 <= minutes < 11 * 60:
            candidates = ["Entrada manana"]
        elif 11 * 60 <= minutes < 13 * 60 + 20:
            candidates = ["Salida mediodia"]
        elif 13 * 60 + 20 <= minutes < 16 * 60 + 30:
            candidates = ["Entrada tarde"]
        elif 16 * 60 + 30 <= minutes <= 22 * 60:
            candidates = ["Salida tarde"]
    else:
        if 6 * 60 <= minutes < 11 * 60:
            candidates = ["Entrada sabado"]
        elif 11 * 60 <= minutes <= 18 * 60:
            candidates = ["Salida sabado"]
    for candidate in candidates:
        if candidate not in used:
            return candidate
    return None


def full_minutes_after(actual, scheduled_dt):
    return int((actual - scheduled_dt).total_seconds() // 60)


def countable_entry_late(delta):
    # Very late marks usually mean a different situation, not a normal late arrival.
    return 1 < delta <= 90


def is_broken_clock_day(mark, date):
    return date == dt.date(2026, 7, 23) and mark["source"].lower().endswith(".xls")


def build_report(marks):
    grouped = {}
    employees = {}
    for mark in marks:
        stamp = dt.datetime.fromisoformat(mark["timestamp"])
        key = (mark["employee_id"], mark["name"], stamp.date())
        grouped.setdefault(key, []).append({**mark, "dt": stamp})
        employees[(mark["employee_id"], mark["name"])] = True

    detail = []
    raw = []
    for mark in sorted(marks, key=lambda m: (m["name"].lower(), m["timestamp"])):
        raw.append(
            {
                "ID": mark["employee_id"],
                "Nombre": mark["name"],
                "FechaHora": mark["timestamp"],
                "Fuente": mark["source"],
            }
        )

    for key in sorted(grouped, key=lambda k: (k[1].lower(), k[2], k[0])):
        emp_id, name, date = key
        day_marks = sorted(grouped[key], key=lambda m: m["dt"])
        slots = expected_slots(date)
        if not slots:
            continue
        assignment = {}
        extra_marks = []
        used = set()
        if any(is_broken_clock_day(mark, date) for mark in day_marks):
            last_mark = day_marks[-1]
            if last_mark["dt"].time() >= dt.time(16, 30):
                assignment["Salida tarde"] = last_mark
                used.add("Salida tarde")
            for mark in day_marks[:-1]:
                extra_marks.append((mark, "Reloj roto 23/07, no contado"))
        else:
            for mark in day_marks:
                slot_name = slot_for_window(mark["dt"].time(), slots, used)
                if slot_name:
                    assignment[slot_name] = mark
                    used.add(slot_name)
                else:
                    extra_marks.append((mark, "Revisar marca adicional"))

        for slot_name, kind, sched_time in slots:
            sched_dt = dt.datetime.combine(date, sched_time)
            mark = assignment.get(slot_name)
            late = 0
            extra = 0
            obs = ""
            actual_text = ""
            if mark:
                actual = mark["dt"]
                actual_text = actual.time().isoformat()
                delta = full_minutes_after(actual, sched_dt)
                if kind == "entrada" and countable_entry_late(delta):
                    late = delta
                elif kind == "entrada" and delta > 90:
                    obs = "Fuera de ventana, no contado"
                if kind == "salida" and delta > 5:
                    extra = delta
            else:
                continue
            detail.append(
                {
                    "ID": emp_id,
                    "Nombre": name,
                    "Fecha": date.isoformat(),
                    "Dia": ["Lunes", "Martes", "Miercoles", "Jueves", "Viernes", "Sabado", "Domingo"][date.weekday()],
                    "Concepto": slot_name,
                    "Hora pautada": sched_time.strftime("%H:%M"),
                    "Marca": actual_text[:5] if actual_text else "",
                    "Minutos tarde": late,
                    "Minutos extra": extra,
                    "Observacion": obs,
                }
            )
        for extra_item in extra_marks:
            mark, extra_obs = extra_item
            detail.append(
                {
                    "ID": emp_id,
                    "Nombre": name,
                    "Fecha": date.isoformat(),
                    "Dia": ["Lunes", "Martes", "Miercoles", "Jueves", "Viernes", "Sabado", "Domingo"][date.weekday()],
                    "Concepto": "Marca sin asignar",
                    "Hora pautada": "",
                    "Marca": mark["dt"].strftime("%H:%M"),
                    "Minutos tarde": 0,
                    "Minutos extra": 0,
                    "Observacion": extra_obs,
                }
            )

    summary = {}
    for row in detail:
        key = (row["ID"], row["Nombre"])
        item = summary.setdefault(
            key,
            {
                "ID": row["ID"],
                "Nombre": row["Nombre"],
                "Total minutos tarde": 0,
                "Total minutos extra": 0,
                "Marcas faltantes": 0,
                "Marcas a revisar": 0,
                "Entradas fuera de ventana": 0,
            },
        )
        item["Total minutos tarde"] += row["Minutos tarde"]
        item["Total minutos extra"] += row["Minutos extra"]
        if row["Observacion"] == "Marca faltante":
            item["Marcas faltantes"] += 1
        if row["Observacion"] == "Revisar marca adicional":
            item["Marcas a revisar"] += 1
        if row["Observacion"] == "Reloj roto 23/07, no contado":
            item["Marcas a revisar"] += 1
        if row["Observacion"] == "Fuera de ventana, no contado":
            item["Entradas fuera de ventana"] += 1

    return {
        "summary": sorted(summary.values(), key=lambda r: r["Nombre"].lower()),
        "detail": detail,
        "raw": raw,
        "rules": [
            ["Lunes a viernes", "08:30 a 12:00 y 14:00 a 18:30"],
            ["Sabados", "09:00 a 13:00"],
            ["Tardanza", "1 minuto de tolerancia; si supera, cuenta desde la hora pautada"],
            ["Extra", "5 minutos de tolerancia; si supera, cuenta desde la hora pautada"],
            ["Segundos", "Se calculan minutos completos: 08:31:59 = 1 minuto"],
            ["Entradas fuera de ventana", "Entradas con más de 90 minutos de demora quedan para revisar y no suman tarde"],
            ["23/07 reloj roto", "En el XLS solo se cuenta la ultima marca del dia para extra; el resto queda a revisar"],
        ],
    }


def main():
    marks = []
    for path in SOURCES:
        if path.suffix.lower() == ".txt":
            marks.extend(parse_txt(path))
        else:
            marks.extend(parse_xml_xls(path))
    report = build_report(marks)
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("attendance_report.json")
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"marks": len(marks), "detail_rows": len(report["detail"]), "employees": len(report["summary"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
