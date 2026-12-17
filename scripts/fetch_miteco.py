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

FUEL_MAP = {
    "g95": "Precio Gasolina 95 E5",
    "g98": "Precio Gasolina 98 E5",
    "diesel": "Precio Gasoleo A",
    "dieselPlus": "Precio Gasoleo Premium",
    "glp": "Precio Gases licuados del petróleo",
}


def parse_es_float(val):
    if not val:
        return None
    try:
        num = float(str(val).strip().replace(",", "."))
        return num if num > 0 else None
    except ValueError:
        return None


def main():
    req = urllib.request.Request(
        MITECO_URL,
        headers={
            "Accept": "application/json",
            "User-Agent": "RutaGasolina-GitHubAction/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            if resp.status != 200:
                print(f"MITECO respondió HTTP {resp.status}", file=sys.stderr)
                return 1
            raw_data = json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print(f"No se pudo descargar MITECO: {exc}", file=sys.stderr)
        return 1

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

    if len(stations) < 100:
        print(f"Muy pocas estaciones ({len(stations)}), abortando.", file=sys.stderr)
        return 1

    os.makedirs("data", exist_ok=True)
    out = {
        "source": "miteco",
        "updatedAt": raw_data.get("Fecha", ""),
        "count": len(stations),
        "stations": stations,
    }
    with open("data/stations.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))

    print(f"Guardadas {len(stations)} estaciones ({out['updatedAt']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
