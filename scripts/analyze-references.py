"""Measure style-colour direction proxies in the six user-supplied maps.

Not a road vectorizer: labels, road casings and railways can contaminate the
measurement. No topology or junction ground truth is inferred from pixels.
Usage: python scripts/analyze-references.py --images <six PNG paths> --output <json>
Requires numpy and Pillow. Original map screenshots are not copied to the repo.
"""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image


def box_blur(a, radius=2):
    padded = np.pad(a, radius, mode='edge')
    integral = np.pad(padded, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    k = radius * 2 + 1
    return (integral[k:, k:] - integral[:-k, k:] - integral[k:, :-k] + integral[:-k, :-k]) / k**2


def signature(image):
    a = np.asarray(image).astype(float)
    # Common light blue-grey road fill, observed in these maps. Excludes dark
    # labels, saturated POIs, green parks and blue water, not all map artefacts.
    road = (np.linalg.norm(a - np.array([215, 224, 229]), axis=2) < 14).astype(float)
    # Common analysis resolution, preserving aspect ratio. Match the candidate
    # renderer so the objective does not compare raw-pixel scales.
    h0, w0 = road.shape
    road = np.asarray(Image.fromarray(road.astype(np.float32)).resize((480, max(80, round(480*h0/w0))), Image.Resampling.BOX))
    smooth = box_blur(road)
    gy, gx = np.gradient(smooth)
    weight = np.hypot(gx, gy)
    theta = np.arctan2(gy, gx) + np.pi / 2
    h, w = road.shape
    tile_scores, tile_angles, tile_densities = [], [], []
    for row in range(4):
        for col in range(6):
            ys = slice(row*h//4, (row+1)*h//4)
            xs = slice(col*w//6, (col+1)*w//6)
            weights, angles = weight[ys, xs], theta[ys, xs]
            total = weights.sum()
            if total < 25:
                continue
            m = (weights * np.exp(angles*4j)).sum() / total
            tile_scores.append(float(abs(m)))
            tile_angles.append(float(np.angle(m)/4))
            tile_densities.append(float(total / weights.size))
    total = weight.sum()
    global_grid = abs((weight*np.exp(theta*4j)).sum()/total) if total else 0
    axis_variation = 1-abs(np.exp(np.array(tile_angles)*4j).mean()) if tile_angles else 0
    hist, _ = np.histogram(theta % np.pi, bins=36, range=(0, np.pi), weights=weight)
    return {
        'globalGrid': round(float(global_grid), 5),
        'localGrid': round(float(np.mean(tile_scores)) if tile_scores else 0, 5),
        'axisVariation': round(float(axis_variation), 5),
        'densityVariation': round(float(np.std(tile_densities)/np.mean(tile_densities)) if tile_densities else 0, 5),
        'orientationHistogram': [round(float(x/hist.sum()), 5) for x in hist],
        'acceptedTiles': len(tile_scores),
        'roadColourFraction': round(float(road.mean()), 5),
        'metricRasterSize': [w, h],
    }


def scale_bar(image):
    a = np.asarray(image)
    h, w, _ = a.shape
    candidates = []
    for y in range(h-22, h-3):
        dark = (a[y, w-300:w-20].max(axis=1) < 65).astype(int)
        padded = np.pad(dark, (1, 1))
        starts = np.where(np.diff(padded) == 1)[0]
        ends = np.where(np.diff(padded) == -1)[0]
        for start, end in zip(starts, ends):
            if end-start >= 75:
                candidates.append((int(end-start), int(w-300+start), int(w-300+end-1), y))
    if not candidates:
        return None
    length, x1, x2, y = max(candidates)
    return {'labelMetres': 500, 'labelSource': 'user-visible label, manually read',
            'pixelEndpoints': [[x1, y], [x2, y]], 'lengthPixels': length-1,
            'metresPerPixel': round(500/(length-1), 6), 'scope': 'this screenshot only'}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--images', nargs=6, required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    samples = []
    for i, filename in enumerate(args.images):
        path = Path(filename)
        image = Image.open(path).convert('RGB')
        w, h = image.size
        # Remove the visible toolbars/scale/footer and Marseille sidebar.
        crop = [150 if i == 5 else 20, 150 if i == 5 else 25, w-75, h-180 if i >= 2 else h-25]
        samples.append({'id': f'fr-{i+1}', 'city': 'paris' if i<3 else 'lyon' if i<5 else 'marseille',
                        'source': 'user-provided Google Maps terrain/map screenshot',
                        'file': path.name, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(),
                        'imageSize': [w, h], 'analysisCrop': crop,
                        'scale': scale_bar(image) if i>=2 else None,
                        'signature': signature(image.crop(crop))})
    output = {'version': 'french-reference-proxies-1',
              'method': 'road-colour gradient orientation; 6x4 tile fourth angular moments',
              'limitations': ['image proxies, not road centreline ground truth', 'no junction/block topology inferred',
                             'unlabelled screenshots not assigned a physical scale',
                             'six screenshots are a small style reference set, not a trained model'],
              'samples': samples}
    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    Path(args.output).write_text(json.dumps(output, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
    print(json.dumps([{'id':s['id'], 'city':s['city'], 'signature':{k:v for k,v in s['signature'].items() if k!='orientationHistogram'},'scale':s['scale']} for s in samples], ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
