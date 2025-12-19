#!/usr/bin/env python3
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import sqlite3
import struct
import sys
import zlib
from dataclasses import dataclass
from typing import Iterable, Optional


PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
JPG_MAGIC = b"\xff\xd8\xff"
GZIP_MAGIC = b"\x1f\x8b"


def _read_varint(buf: bytes, pos: int) -> tuple[int, int]:
    value = 0
    shift = 0
    while True:
        if pos >= len(buf):
            raise ValueError("truncated varint")
        b = buf[pos]
        pos += 1
        value |= (b & 0x7F) << shift
        if (b & 0x80) == 0:
            return value, pos
        shift += 7
        if shift > 70:
            raise ValueError("varint too long")


def _skip_field(buf: bytes, pos: int, wire_type: int) -> int:
    if wire_type == 0:  # varint
        _, pos = _read_varint(buf, pos)
        return pos
    if wire_type == 1:  # 64-bit
        return pos + 8
    if wire_type == 2:  # length-delimited
        length, pos = _read_varint(buf, pos)
        return pos + length
    if wire_type == 5:  # 32-bit
        return pos + 4
    raise ValueError(f"unsupported wire_type={wire_type}")


def extract_mvt_layer_names(tile_pbf: bytes) -> list[str]:
    """
    Minimal Mapbox Vector Tile (MVT) parser that extracts only layer names.

    Tile message: repeated Layer layers = 3 (wire type 2)
    Layer message: required string name = 1 (wire type 2)
    """
    names: list[str] = []
    pos = 0

    while pos < len(tile_pbf):
        key, pos = _read_varint(tile_pbf, pos)
        field_number = key >> 3
        wire_type = key & 0x07

        if field_number != 3 or wire_type != 2:
            pos = _skip_field(tile_pbf, pos, wire_type)
            continue

        msg_len, pos = _read_varint(tile_pbf, pos)
        layer_buf = tile_pbf[pos : pos + msg_len]
        pos += msg_len

        lpos = 0
        layer_name: Optional[str] = None
        while lpos < len(layer_buf):
            lkey, lpos = _read_varint(layer_buf, lpos)
            lfield = lkey >> 3
            lwire = lkey & 0x07
            if lfield == 1 and lwire == 2:
                slen, lpos = _read_varint(layer_buf, lpos)
                raw = layer_buf[lpos : lpos + slen]
                lpos += slen
                try:
                    layer_name = raw.decode("utf-8", "strict")
                except Exception:
                    layer_name = raw.decode("utf-8", "replace")
            else:
                lpos = _skip_field(layer_buf, lpos, lwire)

        if layer_name:
            names.append(layer_name)

    # preserve order but dedupe
    out: list[str] = []
    seen = set()
    for n in names:
        if n not in seen:
            out.append(n)
            seen.add(n)
    return out


def extract_mvt_layer_keys(tile_pbf: bytes) -> dict[str, list[str]]:
    """
    Extract per-layer property key names from an MVT tile.

    Layer message: repeated string keys = 3 (wire type 2)
    """
    layers: dict[str, set[str]] = {}
    pos = 0

    while pos < len(tile_pbf):
        key, pos = _read_varint(tile_pbf, pos)
        field_number = key >> 3
        wire_type = key & 0x07

        if field_number != 3 or wire_type != 2:
            pos = _skip_field(tile_pbf, pos, wire_type)
            continue

        msg_len, pos = _read_varint(tile_pbf, pos)
        layer_buf = tile_pbf[pos : pos + msg_len]
        pos += msg_len

        lpos = 0
        layer_name: Optional[str] = None
        keys: set[str] = set()

        while lpos < len(layer_buf):
            lkey, lpos = _read_varint(layer_buf, lpos)
            lfield = lkey >> 3
            lwire = lkey & 0x07

            if lfield == 1 and lwire == 2:  # name
                slen, lpos = _read_varint(layer_buf, lpos)
                raw = layer_buf[lpos : lpos + slen]
                lpos += slen
                try:
                    layer_name = raw.decode("utf-8", "strict")
                except Exception:
                    layer_name = raw.decode("utf-8", "replace")
                continue

            if lfield == 3 and lwire == 2:  # keys[]
                slen, lpos = _read_varint(layer_buf, lpos)
                raw = layer_buf[lpos : lpos + slen]
                lpos += slen
                try:
                    keys.add(raw.decode("utf-8", "strict"))
                except Exception:
                    keys.add(raw.decode("utf-8", "replace"))
                continue

            lpos = _skip_field(layer_buf, lpos, lwire)

        if layer_name:
            layers.setdefault(layer_name, set()).update(keys)

    return {k: sorted(v) for k, v in layers.items()}


def maybe_decompress(tile_data: bytes) -> bytes:
    if tile_data.startswith(GZIP_MAGIC):
        return gzip.decompress(tile_data)
    # Some MBTiles store zlib-compressed tiles (rare, but easy to try).
    try:
        return zlib.decompress(tile_data)
    except Exception:
        return tile_data


def detect_tile_kind(raw: bytes) -> str:
    if raw.startswith(PNG_MAGIC):
        return "raster:png"
    if raw.startswith(JPG_MAGIC):
        return "raster:jpg"
    # Heuristic: if it isn't a common raster header, assume vector pbf.
    return "vector:pbf"


@dataclass(frozen=True)
class MbtilesSample:
    z: int
    x: int
    y: int
    stored_len: int
    raw_len: int
    kind: str
    layers: list[str]


def _parse_bounds(bounds: str) -> Optional[tuple[float, float, float, float]]:
    # MBTiles bounds: "minLon,minLat,maxLon,maxLat"
    try:
        parts = [float(p.strip()) for p in bounds.split(",")]
        if len(parts) != 4:
            return None
        min_lon, min_lat, max_lon, max_lat = parts
        return min_lon, min_lat, max_lon, max_lat
    except Exception:
        return None


def _lonlat_to_xyz(lon: float, lat: float, z: int) -> tuple[int, int]:
    n = 1 << z
    x = int((lon + 180.0) / 360.0 * n)
    lat = max(min(lat, 85.05112878), -85.05112878)
    lat_rad = math.radians(lat)
    y = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    x = max(0, min(n - 1, x))
    y = max(0, min(n - 1, y))
    return x, y


def _read_varints(buf: bytes) -> list[int]:
    vals: list[int] = []
    pos = 0
    while pos < len(buf):
        v, pos = _read_varint(buf, pos)
        vals.append(v)
    return vals


def _decompress_by_code(data: bytes, code: int) -> bytes:
    # PMTiles v3 commonly uses: 0=none, 2=gzip. Some tools may use 1 for gzip too.
    if code == 0:
        return data
    if data.startswith(GZIP_MAGIC):
        return gzip.decompress(data)
    # Best-effort fallbacks.
    for fn in (gzip.decompress, zlib.decompress):
        try:
            return fn(data)
        except Exception:
            pass
    return data


@dataclass(frozen=True)
class PmtilesHeader:
    version: int
    root_dir_offset: int
    root_dir_length: int
    json_metadata_offset: int
    json_metadata_length: int
    leaf_dirs_offset: int
    leaf_dirs_length: int
    tile_data_offset: int
    tile_data_length: int
    num_addressed_tiles: int
    num_tile_entries: int
    num_tile_contents: int
    clustered: int
    internal_compression: int
    tile_compression: int
    tile_type: int
    min_zoom: int
    max_zoom: int
    min_lon_e7: int
    min_lat_e7: int
    max_lon_e7: int
    max_lat_e7: int
    center_zoom: int
    center_lon_e7: int
    center_lat_e7: int


def read_pmtiles_header(f) -> PmtilesHeader:
    head = f.read(127)
    if len(head) < 127:
        raise ValueError("truncated header")
    if head[:7] != b"PMTiles":
        raise ValueError("not a PMTiles file")
    version = head[7]

    (
        root_dir_offset,
        root_dir_length,
        json_metadata_offset,
        json_metadata_length,
        leaf_dirs_offset,
        leaf_dirs_length,
        tile_data_offset,
        tile_data_length,
        num_addressed_tiles,
        num_tile_entries,
        num_tile_contents,
    ) = struct.unpack_from("<11Q", head, 8)

    clustered, internal_compression, tile_compression, tile_type, min_zoom, max_zoom = struct.unpack_from(
        "<6B", head, 96
    )
    min_lon_e7, min_lat_e7, max_lon_e7, max_lat_e7 = struct.unpack_from("<4i", head, 102)
    center_zoom = head[118]
    center_lon_e7 = struct.unpack_from("<i", head, 119)[0]
    center_lat_e7 = struct.unpack_from("<i", head, 123)[0]

    return PmtilesHeader(
        version=version,
        root_dir_offset=root_dir_offset,
        root_dir_length=root_dir_length,
        json_metadata_offset=json_metadata_offset,
        json_metadata_length=json_metadata_length,
        leaf_dirs_offset=leaf_dirs_offset,
        leaf_dirs_length=leaf_dirs_length,
        tile_data_offset=tile_data_offset,
        tile_data_length=tile_data_length,
        num_addressed_tiles=num_addressed_tiles,
        num_tile_entries=num_tile_entries,
        num_tile_contents=num_tile_contents,
        clustered=clustered,
        internal_compression=internal_compression,
        tile_compression=tile_compression,
        tile_type=tile_type,
        min_zoom=min_zoom,
        max_zoom=max_zoom,
        min_lon_e7=min_lon_e7,
        min_lat_e7=min_lat_e7,
        max_lon_e7=max_lon_e7,
        max_lat_e7=max_lat_e7,
        center_zoom=center_zoom,
        center_lon_e7=center_lon_e7,
        center_lat_e7=center_lat_e7,
    )


def read_pmtiles_metadata(f, hdr: PmtilesHeader) -> dict:
    f.seek(hdr.json_metadata_offset)
    blob = f.read(hdr.json_metadata_length)
    blob = _decompress_by_code(blob, hdr.internal_compression)
    return json.loads(blob.decode("utf-8"))


def read_pmtiles_root_directory(f, hdr: PmtilesHeader) -> list[tuple[int, int, int, int]]:
    """
    Returns a list of entries: (tile_id, run_length, tile_offset, tile_length)
    tile_offset is relative to hdr.tile_data_offset.
    """
    f.seek(hdr.root_dir_offset)
    blob = f.read(hdr.root_dir_length)
    blob = _decompress_by_code(blob, hdr.internal_compression)
    vals = _read_varints(blob)
    if not vals:
        return []
    n = vals[0]
    if len(vals) != 1 + 4 * n:
        raise ValueError(f"unexpected directory encoding: n={n} varints={len(vals)}")

    deltas = vals[1 : 1 + n]
    runlens = vals[1 + n : 1 + 2 * n]
    lengths = vals[1 + 2 * n : 1 + 3 * n]
    offsets = vals[1 + 3 * n : 1 + 4 * n]

    tile_ids: list[int] = []
    cur = 0
    for d in deltas:
        cur += d
        tile_ids.append(cur)

    abs_offsets: list[int] = []
    cur_off = 0
    for i, o in enumerate(offsets):
        if o == 0:
            cur_off = cur_off + (lengths[i - 1] if i > 0 else 0)
        else:
            cur_off = o - 1
        abs_offsets.append(cur_off)

    out: list[tuple[int, int, int, int]] = []
    for tid, rl, off, ln in zip(tile_ids, runlens, abs_offsets, lengths):
        out.append((tid, rl, off, ln))
    return out


def read_pmtiles_tile_blob(f, hdr: PmtilesHeader, tile_offset: int, tile_length: int) -> bytes:
    f.seek(hdr.tile_data_offset + tile_offset)
    blob = f.read(tile_length)
    return _decompress_by_code(blob, hdr.tile_compression)


def inspect_mbtiles(path: str, sample_zooms: Iterable[int] | None = None) -> tuple[dict[str, str], list[MbtilesSample]]:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        tables = {
            r["name"]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        if "tiles" not in tables:
            raise SystemExit(f"{path}: missing tiles table; tables={sorted(tables)}")

        metadata: dict[str, str] = {}
        if "metadata" in tables:
            for r in conn.execute("SELECT name, value FROM metadata"):
                metadata[str(r["name"])] = str(r["value"])

        zr = conn.execute("SELECT MIN(zoom_level) AS minz, MAX(zoom_level) AS maxz FROM tiles").fetchone()
        minz = int(zr["minz"]) if zr["minz"] is not None else None
        maxz = int(zr["maxz"]) if zr["maxz"] is not None else None

        if sample_zooms is None:
            zs: list[int] = []
            if minz is not None:
                zs.append(minz)
            if maxz is not None and maxz != minz:
                zs.append(maxz)
            if minz is not None and maxz is not None:
                mid = (minz + maxz) // 2
                if mid not in zs:
                    zs.append(mid)
            sample_zooms = zs or [0]

        samples: list[MbtilesSample] = []
        bounds = _parse_bounds(metadata.get("bounds", "")) if metadata else None
        center_lonlat: Optional[tuple[float, float]] = None
        if bounds:
            min_lon, min_lat, max_lon, max_lat = bounds
            center_lonlat = ((min_lon + max_lon) / 2.0, (min_lat + max_lat) / 2.0)

        for z in sample_zooms:
            row = None
            if center_lonlat:
                lon, lat = center_lonlat
                x, y_xyz = _lonlat_to_xyz(lon, lat, int(z))
                n = 1 << int(z)
                y_tms = (n - 1) - y_xyz
                row = conn.execute(
                    "SELECT zoom_level, tile_column, tile_row, tile_data, length(tile_data) AS l "
                    "FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=? LIMIT 1",
                    (int(z), int(x), int(y_tms)),
                ).fetchone()

            if row is None:
                row = conn.execute(
                    "SELECT zoom_level, tile_column, tile_row, tile_data, length(tile_data) AS l "
                    "FROM tiles WHERE zoom_level=? LIMIT 1",
                    (int(z),),
                ).fetchone()
            if not row:
                continue
            stored = bytes(row["tile_data"])
            raw = maybe_decompress(stored)
            kind = detect_tile_kind(raw)
            layers: list[str] = []
            if kind == "vector:pbf":
                try:
                    layers = extract_mvt_layer_names(raw)
                except Exception:
                    layers = []

            samples.append(
                MbtilesSample(
                    z=int(row["zoom_level"]),
                    x=int(row["tile_column"]),
                    y=int(row["tile_row"]),
                    stored_len=int(row["l"]),
                    raw_len=len(raw),
                    kind=kind,
                    layers=layers,
                )
            )

        return metadata, samples
    finally:
        conn.close()


def is_pmtiles(path: str) -> bool:
    try:
        with open(path, "rb") as f:
            head = f.read(8)
        return head.startswith(b"PMTiles")
    except Exception:
        return False


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Inspect MBTiles/PMTiles to verify vector tile layers.")
    parser.add_argument("paths", nargs="+", help="Paths to .mbtiles/.pmtiles files")
    parser.add_argument("--zooms", default="", help="Comma-separated zooms to sample (e.g. 0,5,10)")
    parser.add_argument("--max-layers", type=int, default=40, help="Max layer names to print per section")
    parser.add_argument("--max-keys", type=int, default=60, help="Max field keys to print per layer")
    parser.add_argument("--pmtiles-max-tiles", type=int, default=30, help="Max PMTiles tile entries to scan for keys")
    args = parser.parse_args(argv)

    zooms: Optional[list[int]] = None
    if args.zooms.strip():
        zooms = [int(z.strip()) for z in args.zooms.split(",") if z.strip()]

    for path in args.paths:
        print(f"\n== {path} ==")
        if not os.path.exists(path):
            print("missing")
            continue

        if path.lower().endswith(".mbtiles"):
            meta, samples = inspect_mbtiles(path, zooms)
            fmt = meta.get("format", "")
            name = meta.get("name", "")
            bounds = meta.get("bounds", "")
            minzoom = meta.get("minzoom", "")
            maxzoom = meta.get("maxzoom", "")
            ttype = meta.get("type", "")
            print(f"metadata: name={name!r} format={fmt!r} type={ttype!r} bounds={bounds!r} minzoom={minzoom!r} maxzoom={maxzoom!r}")

            json_meta = meta.get("json")
            if json_meta:
                try:
                    j = json.loads(json_meta)
                    vls = j.get("vector_layers")
                    if isinstance(vls, list):
                        layer_ids = [vl.get("id") for vl in vls if isinstance(vl, dict)]
                        layer_ids = [x for x in layer_ids if isinstance(x, str)]
                        if layer_ids:
                            preview = ", ".join(layer_ids[: args.max_layers])
                            suffix = " ..." if len(layer_ids) > args.max_layers else ""
                            print(f"metadata.json vector_layers ({len(layer_ids)}): {preview}{suffix}")

                        # Show schema fields, if present.
                        for vl in vls:
                            if not isinstance(vl, dict):
                                continue
                            lid = vl.get("id")
                            fields = vl.get("fields") or {}
                            if not isinstance(lid, str) or not isinstance(fields, dict) or not fields:
                                continue
                            keys = list(fields.keys())
                            preview = ", ".join(keys[: args.max_keys])
                            suffix = " ..." if len(keys) > args.max_keys else ""
                            print(f"layer {lid} fields ({len(keys)}): {preview}{suffix}")
                except Exception as e:
                    print(f"metadata.json: parse failed: {e}")

            # Optionally extract keys from sampled tiles.
            key_union: dict[str, set[str]] = {}
            for s in samples:
                layer_str = ", ".join(s.layers[:30]) + (" ..." if len(s.layers) > 30 else "")
                print(
                    f"sample z={s.z} x={s.x} y={s.y} stored={s.stored_len}B raw={s.raw_len}B kind={s.kind}"
                    + (f" layers=[{layer_str}]" if s.layers else "")
                )
                if s.kind == "vector:pbf":
                    conn = sqlite3.connect(path)
                    try:
                        row = conn.execute(
                            "SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=? LIMIT 1",
                            (s.z, s.x, s.y),
                        ).fetchone()
                        if row:
                            raw = maybe_decompress(bytes(row[0]))
                            layer_keys = extract_mvt_layer_keys(raw)
                            for lname, keys in layer_keys.items():
                                key_union.setdefault(lname, set()).update(keys)
                    finally:
                        conn.close()

            if samples and all(s.kind == "vector:pbf" for s in samples):
                all_layers = sorted({ln for s in samples for ln in s.layers})
                if all_layers:
                    preview = ", ".join(all_layers[: args.max_layers])
                    suffix = " ..." if len(all_layers) > args.max_layers else ""
                    print(f"union layer names from samples ({len(all_layers)}): {preview}{suffix}")
                else:
                    print("vector tiles detected, but failed to extract layer names from samples (compression/format may differ).")
                if key_union:
                    print("union field keys from samples:")
                    for lname in sorted(key_union.keys())[: args.max_layers]:
                        keys = sorted(key_union[lname])
                        preview = ", ".join(keys[: args.max_keys])
                        suffix = " ..." if len(keys) > args.max_keys else ""
                        print(f"  {lname} ({len(keys)}): {preview}{suffix}")
            elif samples:
                kinds = sorted({s.kind for s in samples})
                print(f"tile kinds from samples: {', '.join(kinds)}")
        elif path.lower().endswith(".pmtiles") or is_pmtiles(path):
            size = os.path.getsize(path)
            print(f"pmtiles detected (size={size} bytes).")
            with open(path, "rb") as f:
                hdr = read_pmtiles_header(f)
                print(
                    "header:"
                    f" v{hdr.version} tile_type={hdr.tile_type} tile_comp={hdr.tile_compression} internal_comp={hdr.internal_compression}"
                    f" minz={hdr.min_zoom} maxz={hdr.max_zoom}"
                    f" bounds=({hdr.min_lon_e7/1e7},{hdr.min_lat_e7/1e7},{hdr.max_lon_e7/1e7},{hdr.max_lat_e7/1e7})"
                    f" center=({hdr.center_zoom},{hdr.center_lon_e7/1e7},{hdr.center_lat_e7/1e7})"
                )

                meta = read_pmtiles_metadata(f, hdr)
                vls = meta.get("vector_layers")
                if isinstance(vls, list):
                    layer_ids = [vl.get("id") for vl in vls if isinstance(vl, dict)]
                    layer_ids = [x for x in layer_ids if isinstance(x, str)]
                    if layer_ids:
                        preview = ", ".join(layer_ids[: args.max_layers])
                        suffix = " ..." if len(layer_ids) > args.max_layers else ""
                        print(f"metadata vector_layers ({len(layer_ids)}): {preview}{suffix}")

                    for vl in vls:
                        if not isinstance(vl, dict):
                            continue
                        lid = vl.get("id")
                        fields = vl.get("fields") or {}
                        if not isinstance(lid, str) or not isinstance(fields, dict) or not fields:
                            continue
                        keys = list(fields.keys())
                        preview = ", ".join(keys[: args.max_keys])
                        suffix = " ..." if len(keys) > args.max_keys else ""
                        print(f"layer {lid} fields ({len(keys)}): {preview}{suffix}")

                # Best-effort: scan tile entries in root directory and union keys.
                # This works for simple PMTiles where the root directory contains tile entries directly.
                if hdr.leaf_dirs_length != 0:
                    print(f"note: leaf directories present (leaf_dirs_length={hdr.leaf_dirs_length}); tile key scanning is currently root-only.")
                entries = read_pmtiles_root_directory(f, hdr)
                if entries:
                    key_union: dict[str, set[str]] = {}
                    scanned = 0
                    for _, _, off, ln in entries:
                        if scanned >= args.pmtiles_max_tiles:
                            break
                        if ln <= 0:
                            continue
                        blob = read_pmtiles_tile_blob(f, hdr, off, ln)
                        if not blob:
                            continue
                        layer_keys = extract_mvt_layer_keys(blob)
                        for lname, keys in layer_keys.items():
                            key_union.setdefault(lname, set()).update(keys)
                        scanned += 1

                    if key_union:
                        print(f"union field keys from {scanned} tile entries:")
                        for lname in sorted(key_union.keys())[: args.max_layers]:
                            keys = sorted(key_union[lname])
                            preview = ", ".join(keys[: args.max_keys])
                            suffix = " ..." if len(keys) > args.max_keys else ""
                            print(f"  {lname} ({len(keys)}): {preview}{suffix}")
        else:
            print("unsupported file type")

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
