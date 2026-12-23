#!/usr/bin/env python3
"""Estrae le tile da uno o più file MBTiles nella cartella "map/tile", usata dalla pagina "Offline".

Uso:
    python3 create-tiles.py mappa.mbtiles [altra.mbtiles ...] [--output CARTELLA] [--force]
    python3 create-tiles.py            (aggiorna solo l'elenco delle mappe già estratte)

Ogni file viene estratto in map/tile/<nome del file>/{z}/{x}/{y}.<estensione>
(schema XYZ usato da Leaflet), insieme a un file metadata.json con zoom e confini.
Alla fine viene riscritto map/tile/tiles.js, l'elenco delle mappe che l'app legge per mostrare
la pagina "Offline" (anche quando index.html è aperto direttamente dal disco).
"""
import argparse
import json
import os
import sqlite3
import sys

PROJECT_ROOT = os.path.dirname(os.path.abspath(__file__))
# Cartella di output predefinita: "map/tile" dentro il progetto
DEFAULT_OUTPUT = os.path.join(PROJECT_ROOT, "map", "tile")
INDEX_FILE = "tiles.js"

# Estensione dei file in base al campo "format" dei metadati MBTiles
EXTENSIONS = {"png": "png", "jpg": "jpg", "jpeg": "jpg", "webp": "webp", "pbf": "pbf"}
# Formati che Leaflet può mostrare come immagini (le tile vettoriali .pbf no)
RASTER_FORMATS = {"png", "jpg", "webp"}

BATCH_SIZE = 1000


def read_metadata(cursor):
    """Legge la tabella 'metadata' (se presente) come dizionario."""
    try:
        cursor.execute("SELECT name, value FROM metadata")
        return {name: value for name, value in cursor.fetchall()}
    except sqlite3.DatabaseError:
        return {}


def tile_extension(metadata, first_tile):
    """Determina l'estensione dai metadati o, in mancanza, dai primi byte della tile."""
    fmt = (metadata.get("format") or "").lower()
    if fmt in EXTENSIONS:
        return EXTENSIONS[fmt]
    if first_tile:
        if first_tile.startswith(b"\x89PNG"):
            return "png"
        if first_tile.startswith(b"\xff\xd8"):
            return "jpg"
        if first_tile[:4] == b"RIFF" and first_tile[8:12] == b"WEBP":
            return "webp"
    return "png"


def parse_bounds(value):
    """'ovest,sud,est,nord' -> [ovest, sud, est, nord], oppure None se non valido."""
    try:
        bounds = [float(v) for v in str(value).split(",")]
    except ValueError:
        return None
    return bounds if len(bounds) == 4 else None


def web_path(folder):
    """Percorso della cartella relativo a index.html, con le barre "/" usate dal browser."""
    return os.path.relpath(folder, PROJECT_ROOT).replace(os.sep, "/")


def extract(mbtiles_path, output_root, force):
    name = os.path.splitext(os.path.basename(mbtiles_path))[0]
    output_dir = os.path.join(output_root, name)

    if os.path.exists(output_dir) and os.listdir(output_dir) and not force:
        print(f"Errore: la cartella '{output_dir}' esiste già. Usa --force per sovrascriverla.")
        return False

    try:
        conn = sqlite3.connect(f"file:{mbtiles_path}?mode=ro", uri=True)
        cursor = conn.cursor()
        metadata = read_metadata(cursor)
        cursor.execute("SELECT tile_data FROM tiles LIMIT 1")
        first = cursor.fetchone()
    except sqlite3.DatabaseError as err:
        print(f"Errore: '{mbtiles_path}' non è un file MBTiles valido ({err}).")
        return False

    if first is None:
        print(f"Errore: '{mbtiles_path}' non contiene tile.")
        conn.close()
        return False

    ext = tile_extension(metadata, first[0])
    print(f"Estrazione di '{mbtiles_path}' in '{output_dir}' (formato {ext})...")

    count = 0
    zooms = set()
    cursor.execute("SELECT zoom_level, tile_column, tile_row, tile_data FROM tiles")
    while True:
        rows = cursor.fetchmany(BATCH_SIZE)
        if not rows:
            break
        for z, x, y_tms, tile_data in rows:
            # Nota importante: L'MBTiles usa lo schema TMS (origine in basso a sinistra),
            # mentre Leaflet si aspetta la coordinata Y invertita (schema OSM/Google).
            # Convertiamo la Y di TMS in Y standard (OSM):
            y_osm = (1 << z) - 1 - y_tms

            # Creazione della struttura di cartelle: output_dir/z/x/
            tile_folder = os.path.join(output_dir, str(z), str(x))
            os.makedirs(tile_folder, exist_ok=True)

            # Scrittura del file binario dell'immagine (es. map/tile/mappa/12/2048/1405.png)
            with open(os.path.join(tile_folder, f"{y_osm}.{ext}"), "wb") as f:
                f.write(tile_data)

            zooms.add(z)
            count += 1
        if sys.stdout.isatty():
            print(f"  {count} tile...", end="\r", flush=True)

    conn.close()
    if sys.stdout.isatty():
        print(" " * 40, end="\r")

    info = {
        "name": metadata.get("name", name),
        "format": ext,
        "minzoom": min(zooms),
        "maxzoom": max(zooms),
        "bounds": parse_bounds(metadata["bounds"]) if metadata.get("bounds") else None,
        "attribution": metadata.get("attribution", ""),
        "url": f"{web_path(output_dir)}/{{z}}/{{x}}/{{y}}.{ext}",
        "tiles": count,
    }
    with open(os.path.join(output_dir, "metadata.json"), "w", encoding="utf-8") as f:
        json.dump(info, f, indent=2, ensure_ascii=False)

    print(f"Estrazione completata! Estratte {count} tile (zoom {info['minzoom']}–{info['maxzoom']}) nella cartella '{output_dir}'.")
    if ext not in RASTER_FORMATS:
        print(f"Attenzione: le tile '{ext}' sono vettoriali e non possono essere mostrate nella pagina Offline.")
    return True


def describe_tileset(folder):
    """Descrive una cartella {z}/{x}/{y} di tile, oppure restituisce None se non lo è."""
    zooms = sorted(int(d) for d in os.listdir(folder) if d.isdigit() and os.path.isdir(os.path.join(folder, d)))
    if not zooms:
        return None

    metadata = {}
    meta_path = os.path.join(folder, "metadata.json")
    if os.path.isfile(meta_path):
        try:
            with open(meta_path, encoding="utf-8") as f:
                metadata = json.load(f)
        except (OSError, ValueError):
            metadata = {}

    ext = metadata.get("format")
    if not ext:
        # Senza metadati l'estensione si ricava dal primo file trovato.
        for _, _, files in os.walk(os.path.join(folder, str(zooms[0]))):
            if files:
                ext = os.path.splitext(files[0])[1].lstrip(".").lower()
                break
    ext = EXTENSIONS.get(ext, ext)
    if ext not in RASTER_FORMATS:
        return None

    bounds = metadata.get("bounds")
    return {
        "name": metadata.get("name") or os.path.basename(folder),
        "folder": os.path.basename(folder),
        "format": ext,
        "minzoom": zooms[0],
        "maxzoom": zooms[-1],
        "bounds": bounds if isinstance(bounds, list) and len(bounds) == 4 else None,
        "attribution": metadata.get("attribution", ""),
        "url": f"{web_path(folder)}/{{z}}/{{x}}/{{y}}.{ext}",
    }


def write_index(output_root):
    """Riscrive tiles.js con l'elenco delle mappe presenti in output_root."""
    if not os.path.isdir(output_root):
        print(f"Nessuna mappa offline: la cartella '{output_root}' non esiste.")
        return []

    tilesets = []
    root_set = describe_tileset(output_root)
    if root_set:
        tilesets.append(root_set)
    for entry in sorted(os.listdir(output_root)):
        folder = os.path.join(output_root, entry)
        if os.path.isdir(folder) and not entry.isdigit():
            tileset = describe_tileset(folder)
            if tileset:
                tilesets.append(tileset)

    index_path = os.path.join(output_root, INDEX_FILE)
    with open(index_path, "w", encoding="utf-8") as f:
        f.write("// Generato da create-tiles.py / CreateTiles.java: elenco delle mappe offline mostrate nella pagina \"Offline\".\n")
        f.write("window.SVOMAPS_OFFLINE_TILESETS = ")
        json.dump(tilesets, f, indent=2, ensure_ascii=False)
        f.write(";\n")

    names = ", ".join(t["folder"] for t in tilesets) or "nessuna"
    print(f"Elenco aggiornato: {index_path} ({len(tilesets)} mappe: {names}).")
    if os.path.abspath(output_root) != os.path.abspath(DEFAULT_OUTPUT):
        print(f"Nota: la pagina Offline legge solo le mappe in '{DEFAULT_OUTPUT}'.")
    return tilesets


def main():
    parser = argparse.ArgumentParser(description="Estrae le tile da file MBTiles nella cartella 'map/tile' (pagina Offline).")
    parser.add_argument("mbtiles", nargs="*", help="uno o più file .mbtiles da estrarre (senza file: aggiorna solo l'elenco)")
    parser.add_argument("--output", default=DEFAULT_OUTPUT, help=f"cartella di destinazione (predefinita: {DEFAULT_OUTPUT})")
    parser.add_argument("--force", action="store_true", help="sovrascrive le tile già estratte")
    args = parser.parse_args()

    ok = True
    for path in args.mbtiles:
        if not os.path.isfile(path):
            print(f"Errore: File {path} non trovato.")
            ok = False
            continue
        print(f"Extracting tiles from {path} to {args.output}")
        ok = extract(path, args.output, args.force) and ok

    write_index(args.output)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
