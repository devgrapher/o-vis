# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "Pillow", "scipy", "rasterio"]
# ///
"""Rebuild the local Dosolsan race with uv run scripts/prepare.py activity.gpx scan.jpg surface.tif map.osm

scan.jpg is the original 4960x6972 image extracted using pdfimages -j from the M21E PDF.
surface.tif is Copernicus GLO-30 N36_00_E127_00. The OpenStreetMap extract covers
https://api.openstreetmap.org/api/0.6/map?bbox=127.3356,36.2947,127.3914,36.3399
"""

from datetime import datetime
from pathlib import Path
import json
import sys
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image, ImageDraw, ImageFilter
import rasterio
from rasterio.enums import Resampling
from scipy.ndimage import gaussian_filter

from relief import paint

OUTPUT = Path(__file__).resolve().parents[1] / 'public' / 'data'
CENTER = (127.3635, 36.3173)
# Local plane, metres per degree. x is east, z is south and y is up.
SCALE = (89800, -110970)
# Official cumulative seconds from https://eventor.orienteering.kr/events/17/classes/214/people/56
SPLITS = [0, 689, 971, 1050, 1134, 1308, 1602, 2133, 2287, 2392, 2590, 2759,
          3372, 3550, 3901, 4185, 4206]
# Measured on a 1068x1500 preview. Start triangle, 15 control centres, double finish circle.
SYMBOLS = np.array([
    [601.6, 908.9], [235.42, 419.81], [345.21, 145.31], [419.44, 153.03],
    [487.1, 92.11], [560.61, 186.15], [402.48, 302.44], [333.22, 792.22],
    [432.36, 760.27], [425.50, 713.45], [303.94, 705.68], [291.07, 834.79],
    [370.94, 900.15], [232.36, 1013.5], [259.21, 1289.81], [488.57, 1291.04],
    [545.58, 1300.04],
])


def local(node):
    return ((float(node.get('lon')) - CENTER[0]) * SCALE[0],
            (float(node.get('lat')) - CENTER[1]) * SCALE[1])


def race(gpx):
    points = ET.parse(gpx).findall('.//{*}trkpt')
    timestamps = [datetime.fromisoformat(p.findtext('{*}time')).timestamp() for p in points]
    if not np.all(np.diff(timestamps) == 1) or len(points) < SPLITS[-1] + 1:
        raise ValueError('Expected the one-second Garmin recording for M21E')
    track = np.array([(*local(p), float(p.findtext('{*}ele'))) for p in points])
    # The triangle is about 50 m after the timed start. Use only timed punches for fitting.
    anchors = np.column_stack((SYMBOLS, np.ones(len(SYMBOLS))))
    punches = track[SPLITS[1:], :2]
    transform = np.linalg.lstsq(anchors[1:], punches, rcond=None)[0]
    controls = anchors @ transform
    offsets = np.linalg.norm(controls[1:] - punches, axis=1)
    print(f'Control offsets mean {offsets.mean():.1f} m, maximum {offsets.max():.1f} m')
    payload = dict(track=track.round(2).tolist(), splits=SPLITS, controls=controls.round(2).tolist(),
                   mapToWorld=transform.T.ravel().tolist(), distance=6544.26, ascent=444.89)
    (OUTPUT / 'race.json').write_text(json.dumps(payload, separators=(',', ':')))
    return track, transform


def competition_map(scan):
    image = Image.open(scan).convert('RGB')
    # Exclude the margin, specification, legend and logos from the terrain overlay.
    boundary = [(253, 51), (600, 51), (682, 55), (646, 118), (699, 158),
                (731, 159), (728, 1020), (695, 1062), (646, 1164), (635, 1289),
                (657, 1370), (422, 1428), (184, 1428), (51, 1361), (54, 1307),
                (114, 1144), (122, 836), (53, 695), (54, 499), (98, 378),
                (163, 328), (184, 266)]
    image = image.crop((0, 0, image.width * 750 // 1068, image.height)).resize((3000, 6000), Image.Resampling.LANCZOS)
    mask = Image.new('L', image.size)
    ImageDraw.Draw(mask).polygon([(4*x, 4*y) for x, y in boundary], fill=255)
    image.putalpha(mask.filter(ImageFilter.GaussianBlur(6)))
    image.save(OUTPUT / 'course.webp', quality=91, method=4)
    # On the orienteering map, saturated green indicates thicker vegetation.
    preview = np.asarray(image.resize((750, 1500)), dtype='float32')
    density = np.clip((preview[:, :, 1] - preview[:, :, 0]) / 70, 0, 1)
    return gaussian_filter(density, 5), np.asarray(mask.resize((750, 1500)))


def elevation(source):
    # Expand by half a grid step so the outermost pixel centres are exactly +/- 2400 m.
    dx, dz = 2405 / SCALE[0], 2405 / -SCALE[1]
    lon, lat = CENTER
    with rasterio.open(source) as dataset:
        assert dataset.crs.to_epsg() == 4326
        window = dataset.window(lon - dx, lat - dz, lon + dx, lat + dz)
        heights = dataset.read(1, window=window, out_shape=(481, 481),
                               resampling=Resampling.bilinear).astype('float32')
    # Soften roof and canopy artefacts in the surface model before vertical exaggeration.
    heights = gaussian_filter(heights, 1.25)
    (heights * 10).round().astype('<u2').tofile(OUTPUT / 'height.bin')
    return heights


def rings(lines):
    while lines:
        ring = lines.pop()
        while ring[0] != ring[-1]:
            for i, line in enumerate(lines):
                if ring[-1] == line[0]:
                    ring.extend(line[1:])
                elif ring[-1] == line[-1]:
                    ring.extend(line[-2::-1])
                else:
                    continue
                lines.pop(i)
                break
            else:
                # The extract can clip riverbanks outside our northern edge.
                if max(ring[0][1], ring[-1][1]) < -2400:
                    ring.append(ring[0])
                break
        if ring[0] == ring[-1]:
            yield ring


def vectors(filename):
    root = ET.parse(filename)
    nodes = {p.get('id'): local(p) for p in root.findall('node')}
    ways = {w.get('id'): [nodes[n.get('ref')] for n in w.findall('nd')] for w in root.findall('way')}

    def tags(element):
        return {t.get('k'): t.get('v') for t in element.findall('tag')}

    for relation in root.findall('relation'):
        data = tags(relation)
        if data.get('type') == 'multipolygon':
            outer = [ways[m.get('ref')].copy() for m in relation.findall('member')
                     if m.get('type') == 'way' and m.get('role') in ('outer', '') and m.get('ref') in ways]
            for polygon in rings(outer):
                yield data, polygon
    for way in root.findall('way'):
        yield tags(way), ways[way.get('id')]


if __name__ == '__main__':
    gpx, scan, surface, osm = sys.argv[1:]
    OUTPUT.mkdir(parents=True, exist_ok=True)
    track, transform = race(gpx)
    vegetation, mask = competition_map(scan)
    paint(list(vectors(osm)), elevation(surface), OUTPUT, track, transform, vegetation, mask)
