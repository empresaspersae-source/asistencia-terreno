#!/usr/bin/env python3
"""
convertir_excel.py — Convierte la exportación del sistema anterior (ASISTENCIA_CONTRATISTAS.xlsx) al formato
de importación del sistema nuevo, y genera un Excel de revisión con lo que NO se puede cargar.

Hojas esperadas:
  - "asistencia diaria": ID | Email ("NOMBRE 12.345.678-9") | Course (contratista) | Date | Time
  - "personal":          First Name (nombre completo) | Last Name (RUT) | Headshot | Email | Course (contratista)
  - "contratistas":      Course (razón social) | Description (RUT) | Image

Reglas (acordadas con Alvaro):
  - Todo queda en la empresa SANTA_ANA (o la que se indique con --empresa).
  - Personas y marcas con RUT inválido o sin RUT NO se cargan: van al Excel de revisión.
  - Los "contratistas" que son motivos de bloqueo se cargan como contratistas normales.
  - Una persona marca una vez por día y empresa: si hay dos marcas el mismo día se deja la primera (la otra va a revisión).
  - Los ID son deterministas: repetir la conversión e importación no duplica nada (sirve para sumar días nuevos).

Uso:
  pip install --user openpyxl            # si falta
  python3 scripts/convertir_excel.py ASISTENCIA_CONTRATISTAS.xlsx [--empresa SANTA_ANA] [--salida datos]
Genera: datos/importacion.json.gz y datos/revision_importacion.xlsx
"""
import argparse, collections, datetime as dt, gzip, hashlib, json, os, re, sys, unicodedata, uuid
from zoneinfo import ZoneInfo

try:
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment
except ImportError:
    sys.exit('Falta openpyxl: pip install --user openpyxl')

ZONA = ZoneInfo('America/Santiago')
NS = uuid.UUID('6f1c2a3e-5b7d-4c8e-9a0b-1c2d3e4f5a6b')  # espacio fijo: mismos datos → mismos ID
RE_EMAIL = re.compile(r'^(.*?)\s+([0-9][0-9.\s]*-?\s*[0-9kK])\s*$')


def norm(s):
    s = unicodedata.normalize('NFD', str(s or '')).encode('ascii', 'ignore').decode()
    return re.sub(r'\s+', ' ', s).strip().lower()


def limpio(s):
    return re.sub(r'\s+', ' ', str(s or '')).strip()


def dv(cuerpo):
    s, m = 0, 2
    for d in reversed(cuerpo):
        s += int(d) * m
        m = 2 if m == 7 else m + 1
    r = 11 - s % 11
    return '0' if r == 11 else 'K' if r == 10 else str(r)


def revisar_rut(x):
    """→ (rutK, rut con formato) o (None, motivo)."""
    if x is None or str(x).strip() == '' or str(x).strip() in ('0', 'SIN RUT'):
        return None, 'Sin RUT'
    k = re.sub(r'[^0-9kK]', '', str(x)).upper()
    if len(k) < 7 or len(k) > 10 or not k[:-1].isdigit():
        return None, f'RUT incompleto o con letras ({x})'
    if dv(k[:-1]) != k[-1]:
        return None, f'Dígito verificador incorrecto ({x}; debería terminar en -{dv(k[:-1])})'
    return k, f'{int(k[:-1]):,}'.replace(',', '.') + '-' + k[-1]


def id_contratista(nombre):
    return 'CONT-' + hashlib.sha1(norm(nombre).encode()).hexdigest()[:12]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('archivo')
    ap.add_argument('--empresa', default='SANTA_ANA')
    ap.add_argument('--salida', default='datos')
    o = ap.parse_args()
    wb = openpyxl.load_workbook(o.archivo, read_only=True, data_only=True)
    hojas = {norm(ws.title): ws for ws in wb.worksheets}
    def hoja(nombre):
        if nombre not in hojas:
            sys.exit(f'No encontré la hoja "{nombre}". Hojas: {", ".join(ws.title for ws in wb.worksheets)}')
        return [r for r in list(hojas[nombre].iter_rows(values_only=True))[1:] if any(v not in (None, '') for v in r)]

    revision = collections.defaultdict(list)

    # ---------- Contratistas ----------
    contratistas = {}  # norm(nombre) → {id, nombre, rut}
    for fila, r in enumerate(hoja('contratistas'), start=2):
        nombre = limpio(r[0])
        if not nombre:
            continue
        rutK, rut = revisar_rut(r[1]) if r[1] not in (None, '') else (None, None)
        if r[1] not in (None, '') and not rutK:
            revision['Contratistas'].append([fila, nombre, r[1], f'RUT del contratista inválido: se carga sin RUT. {rut}'])
        contratistas.setdefault(norm(nombre), {'id': id_contratista(nombre), 'nombre': nombre, 'rut': rut if rutK else ''})

    def contratista(nombre):
        nombre = limpio(nombre)
        if not nombre:
            return None
        k = norm(nombre)
        if k not in contratistas:  # aparece en personas o marcas pero no en la hoja de contratistas
            contratistas[k] = {'id': id_contratista(nombre), 'nombre': nombre, 'rut': '', 'noEstabaEnHoja': True}
        return contratistas[k]

    # ---------- Asistencia (primero, para saber la última contratista/nombre de cada RUT) ----------
    marcas, vistos = [], {}
    ultima = {}  # rutK → (fecha, hora, nombre, contratista)
    for fila, r in enumerate(hoja('asistencia diaria'), start=2):
        id_ant, email, curso, fecha, hora = (list(r) + [None] * 5)[:5]
        base = [fila, id_ant, email, curso, fecha.date().isoformat() if isinstance(fecha, dt.datetime) else fecha, str(hora or '')]
        m = RE_EMAIL.match(limpio(email))
        if not m:
            revision['Marcas no cargadas'].append(base + ['No se encontró un RUT en el nombre']); continue
        rutK, rut = revisar_rut(m.group(2))
        if not rutK:
            revision['Marcas no cargadas'].append(base + [rut]); continue
        if not isinstance(fecha, (dt.datetime, dt.date)):
            revision['Marcas no cargadas'].append(base + ['Fecha inválida']); continue
        f = fecha.date() if isinstance(fecha, dt.datetime) else fecha
        h = hora if isinstance(hora, dt.time) else dt.time(0, 0)
        local = dt.datetime.combine(f, h.replace(microsecond=0), tzinfo=ZONA)
        clave = (rutK, f.isoformat())
        if clave in vistos:
            prev = vistos[clave]
            revision['Marcas repetidas mismo día'].append(base + [f'Ya marcó ese día a las {prev["hora"]}: se deja la primera'])
            if local.strftime('%H:%M:%S') < prev['hora']:  # dejar la más temprana
                prev.update(hora=local.strftime('%H:%M:%S'), timestamp=local.isoformat())
            continue
        c = contratista(curso)
        a = {
            'id': str(uuid.uuid5(NS, f'{id_ant}|{rutK}|{f.isoformat()}')), 'origenId': str(id_ant or ''),
            'rutK': rutK, 'rut': rut, 'nombre': limpio(m.group(1)).upper(),
            'contratistaId': c['id'] if c else '', 'contratista': c['nombre'] if c else '',
            'fecha': f.isoformat(), 'hora': local.strftime('%H:%M:%S'), 'timestamp': local.isoformat(),
        }
        vistos[clave] = a
        marcas.append(a)
        if rutK not in ultima or (a['fecha'], a['hora']) > ultima[rutK][:2]:
            ultima[rutK] = (a['fecha'], a['hora'], a['nombre'], c)

    # ---------- Personas ----------
    personas = {}
    por_rut = collections.defaultdict(list)
    for fila, r in enumerate(hoja('personal'), start=2):
        nombre, rut_txt, _, email, curso = (list(r) + [None] * 5)[:5]
        nombre = limpio(nombre).upper()
        rutK, rut = revisar_rut(rut_txt)
        if not rutK:
            txt = limpio(rut_txt)
            revision['Personas no cargadas'].append([fila, nombre, rut_txt, limpio(curso), rut,
                                                     sum(1 for a in revision['Marcas no cargadas'] if txt and txt in str(a[2]))])
            continue
        por_rut[rutK].append((fila, nombre, rut, limpio(curso)))
    for rutK, filas in por_rut.items():
        nombres = {norm(f[1]) for f in filas}
        if len(nombres) > 1:  # un RUT con dos personas distintas: no se puede saber cuál es la real
            for fila, nombre, rut, curso in filas:
                revision['Personas no cargadas'].append([fila, nombre, rut, curso, 'El mismo RUT aparece con otro nombre: revisar cuál es el correcto', 0])
            continue
        fila, nombre, rut, curso = filas[-1]
        # Si aparece varias veces (mismo nombre), manda el contratista de su última marca
        c = ultima[rutK][3] if len(filas) > 1 and rutK in ultima and ultima[rutK][3] else contratista(curso)
        personas[rutK] = {'id': f'P-{rutK}', 'rut': rut, 'nombre': nombre, 'contratistaId': c['id'] if c else ''}
    # Personas que solo aparecen en la asistencia (ya no están en la hoja "personal")
    solo_asistencia = 0
    for rutK, (f, h, nombre, c) in ultima.items():
        if rutK in personas:
            continue
        if rutK in por_rut:  # estaba en "personal" pero con conflicto de nombre: no se carga
            continue
        personas[rutK] = {'id': f'P-{rutK}', 'rut': next(a['rut'] for a in marcas if a['rutK'] == rutK), 'nombre': nombre,
                          'contratistaId': c['id'] if c else ''}
        solo_asistencia += 1
    # Marcas de personas que quedaron fuera por RUT compartido
    excluidos = {k for k, filas in por_rut.items() if len({norm(f[1]) for f in filas}) > 1}
    for a in [a for a in marcas if a['rutK'] in excluidos]:
        revision['Marcas no cargadas'].append(['', a['origenId'], f"{a['nombre']} {a['rut']}", a['contratista'], a['fecha'], a['hora'], 'El RUT está asignado a dos personas distintas'])
    marcas = [a for a in marcas if a['rutK'] not in excluidos]

    # Mismo nombre con distinto RUT (posible duplicado): se cargan, se revisan en el panel
    por_nombre = collections.defaultdict(list)
    for p in personas.values():
        por_nombre[' '.join(sorted(norm(p['nombre']).split()))].append(p)
    for g in por_nombre.values():
        if len(g) > 1:
            for p in g:
                revision['Posibles duplicados'].append([p['nombre'], p['rut'], contratistas_por_id(contratistas).get(p['contratistaId'], ''),
                                                        'Se cargan; revisar en Panel → Personas → Posibles duplicados'])

    # ---------- Salida ----------
    os.makedirs(o.salida, exist_ok=True)
    datos = {
        'version': 1, 'generado': dt.datetime.now(ZONA).isoformat(), 'archivo': os.path.basename(o.archivo), 'empresa': o.empresa,
        'contratistas': sorted(({k: v for k, v in c.items() if k != 'noEstabaEnHoja'} for c in contratistas.values()), key=lambda c: c['nombre']),
        'personas': sorted(personas.values(), key=lambda p: p['nombre']),
        'asistencias': sorted(marcas, key=lambda a: (a['fecha'], a['hora'])),
    }
    ruta = os.path.join(o.salida, 'importacion.json.gz')
    with gzip.open(ruta, 'wt', encoding='utf-8') as f:
        json.dump(datos, f, ensure_ascii=False, separators=(',', ':'))

    # Excel de revisión
    wbr = openpyxl.Workbook()
    resumen = wbr.active; resumen.title = 'Resumen'
    nuevos_c = [c for c in contratistas.values() if c.get('noEstabaEnHoja')]
    filas_res = [
        ['Concepto', 'Cantidad'],
        ['Empresa asignada', o.empresa],
        ['Contratistas a cargar', len(contratistas)],
        ['  de ellos, no estaban en la hoja "contratistas" (se crean sin RUT)', len(nuevos_c)],
        ['Personas a cargar', len(personas)],
        ['  de ellas, solo aparecen en la asistencia (ya no estaban en "personal")', solo_asistencia],
        ['Personas NO cargadas (RUT inválido, sin RUT o RUT compartido)', len(revision['Personas no cargadas'])],
        ['Marcas a cargar', len(marcas)],
        ['Marcas NO cargadas', len(revision['Marcas no cargadas'])],
        ['Marcas repetidas el mismo día (se dejó la primera)', len(revision['Marcas repetidas mismo día'])],
        ['Posibles duplicados (mismo nombre, distinto RUT) — se cargan', len(revision['Posibles duplicados'])],
        ['Rango de fechas', f"{datos['asistencias'][0]['fecha']} a {datos['asistencias'][-1]['fecha']}" if marcas else '—'],
    ]
    for r in filas_res:
        resumen.append(r)
    if nuevos_c:
        resumen.append([]); resumen.append(['Contratistas que no estaban en la hoja (crear o corregir su RUT en el panel)', ''])
        for c in nuevos_c:
            resumen.append([c['nombre'], ''])
    encabezados = {
        'Personas no cargadas': ['Fila', 'Nombre', 'RUT en el Excel', 'Contratista', 'Motivo', 'Marcas no cargadas'],
        'Marcas no cargadas': ['Fila', 'ID anterior', 'Nombre y RUT', 'Contratista', 'Fecha', 'Hora', 'Motivo'],
        'Marcas repetidas mismo día': ['Fila', 'ID anterior', 'Nombre y RUT', 'Contratista', 'Fecha', 'Hora', 'Detalle'],
        'Posibles duplicados': ['Nombre', 'RUT', 'Contratista', 'Qué hacer'],
        'Contratistas': ['Fila', 'Contratista', 'RUT en el Excel', 'Motivo'],
    }
    for nombre, cab in encabezados.items():
        if not revision[nombre]:
            continue
        ws = wbr.create_sheet(nombre[:31])
        ws.append(cab)
        for r in revision[nombre]:
            ws.append(r)
    for ws in wbr.worksheets:
        for c in ws[1]:
            c.font = Font(bold=True, color='FFFFFF'); c.fill = PatternFill('solid', fgColor='1F6B3E'); c.alignment = Alignment(vertical='center')
        ws.freeze_panes = 'A2'
        for col in ws.columns:
            ancho = max(len(str(c.value or '')) for c in list(col)[:400])
            ws.column_dimensions[col[0].column_letter].width = min(70, max(10, ancho + 2))
        if ws.max_row > 1 and ws.title != 'Resumen':
            ws.auto_filter.ref = ws.dimensions
    ruta_rev = os.path.join(o.salida, 'revision_importacion.xlsx')
    wbr.save(ruta_rev)
    for r in filas_res[1:]:
        print(f'  {r[0]}: {r[1]}')
    print(f'\nArchivo de importación: {ruta}\nRevisión: {ruta_rev}')


def contratistas_por_id(contratistas):
    return {c['id']: c['nombre'] for c in contratistas.values()}


if __name__ == '__main__':
    main()
