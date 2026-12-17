#!/usr/bin/env python3
"""Descarga los precios oficiales de MITECO y genera data/stations.json compacto."""

import json
import os
import sys
import urllib.request

MITECO_URL = (
    "https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/"
    "PreciosCarburantes/EstacionesTerrestres/"
)
DAVITO_COMPACTO_URL = "https://davito.es/api/gasolineras/v1/compacto"

FUEL_MAP = {
    "g95": "Precio Gasolina 95 E5",
    "g98": "Precio Gasolina 98 E5",
    "diesel": "Precio Gasoleo A",
    "dieselPlus": "Precio Gasoleo Premium",
    "glp": "Precio Gases licuados del petróleo",
}


def parse_es_float(val):
    if val is None or val == "":
        return None
    try:
        num = float(str(val).strip().replace(",", "."))
        return num if num > 0 else None
    except ValueError:
        return None


def fetch_from_miteco():
    req = urllib.request.Request(
        MITECO_URL,
        headers={
            "Accept": "application/json",
            "User-Agent": "RutaGasolina-GitHubAction/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        if resp.status != 200:
            raise RuntimeError(f"MITECO respondió HTTP {resp.status}")
        raw_data = json.loads(resp.read().decode("utf-8"))

    stations = []
    for row in raw_data.get("ListaEESSPrecio", []):
        lat = parse_es_float(row.get("Latitud"))
        lon_raw = row.get("Longitud (WGS84)")
        try:
            lon = float(str(lon_raw).strip().replace(",", ".")) if lon_raw else None
        except ValueError:
            lon = None
        if lat is None or lon is None:
            continue

        prices = {}
        for key, miteco_key in FUEL_MAP.items():
            p = parse_es_float(row.get(miteco_key))
            if p is not None:
                prices[key] = p
        if not prices:
            continue

        stations.append(
            {
                "id": str(row.get("IDEESS") or f"{lat}_{lon}"),
                "brand": (row.get("Rótulo") or "Estación").strip(),
                "address": (row.get("Dirección") or "").strip(),
                "municipality": (row.get("Municipio") or "").strip(),
                "province": (row.get("Provincia") or "").strip(),
                "schedule": (row.get("Horario") or "").strip(),
                "margin": (row.get("Margen") or "").strip(),
                "lat": round(lat, 6),
                "lon": round(lon, 6),
                "prices": prices,
            }
        )

    return stations, raw_data.get("Fecha", ""), "miteco"


def fetch_from_davito():
    req = urllib.request.Request(
        DAVITO_COMPACTO_URL,
        headers={
            "Accept": "application/json",
            "User-Agent": "RutaGasolina-GitHubAction/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        if resp.status != 200:
            raise RuntimeError(f"Davito mirror respondió HTTP {resp.status}")
        data = json.loads(resp.read().decode("utf-8"))

    cols = data.get("columnas", [])
    idx = {name: i for i, name in enumerate(cols)}
    stations = []

    for row in data.get("filas", []):
        lat = row[idx["lat"]] if "lat" in idx else None
        lon = row[idx["lon"]] if "lon" in idx else None
        if lat is None or lon is None:
            continue

        prices = {}
        for our_key, mirror_key in (
            ("g95", "gasolina95"),
            ("g98", "gasolina98"),
            ("diesel", "diesel"),
            ("dieselPlus", "diesel_premium"),
            ("glp", "glp"),
        ):
            if mirror_key in idx:
                p = parse_es_float(row[idx[mirror_key]])
                if p is not None:
                    prices[our_key] = p
        if not prices:
            continue

        stations.append(
            {
                "id": str(row[idx["id"]]) if "id" in idx else f"{lat}_{lon}",
                "brand": str(row[idx["rotulo"]] or "Estación").strip(),
                "address": str(row[idx["direccion"]] or "").strip(),
                "municipality": str(row[idx["localidad"]] or "").strip(),
                "province": "",
                "schedule": str(row[idx["horario"]] or "").strip(),
                "margin": "",
                "lat": round(float(lat), 6),
                "lon": round(float(lon), 6),
                "prices": prices,
            }
        )

    return stations, data.get("datos_actualizados", ""), "miteco-mirror"


def main():
    stations = []
    updated_at = ""
    source = "miteco"

    try:
        stations, updated_at, source = fetch_from_miteco()
    except Exception as exc:
        print(f"MITECO directo no disponible ({exc}), probando espejo MITECO...", file=sys.stderr)
        try:
            stations, updated_at, source = fetch_from_davito()
        except Exception as exc2:
            print(f"Tampoco se pudo descargar del espejo: {exc2}", file=sys.stderr)
            return 1

    if len(stations) < 100:
        print(f"Muy pocas estaciones ({len(stations)}), abortando.", file=sys.stderr)
        return 1

    os.makedirs("data", exist_ok=True)
    out = {
        "source": source,
        "updatedAt": updated_at,
        "count": len(stations),
        "stations": stations,
    }
    with open("data/stations.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    print(f"Guardadas {len(stations)} estaciones ({source}, {out['updatedAt']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
