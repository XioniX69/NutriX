#!/usr/bin/env python3
"""Extract three explicitly identified USDA Foundation records, never guess mappings.
Usage: python scripts/import-usda-foundation.py path/to/FoodData_Central_foundation_food_csv_2026-04-30.zip
The expected archive was obtained from the GitHub mirror documented in nutrition-sources.md.
No downloads are performed by this script.
"""
import csv, hashlib, io, json, sys, zipfile
from pathlib import Path

EXPECTED = '70457ee9d9342f43bda2010318c85f04210c689fdeb9cd2da4c513b0e8dbc655'
SELECTED = {
    '2512381': ('Рис белый длиннозёрный, необогащённый, сухой', 'Rice, white, long grain, unenriched, raw'),
    '2646170': ('Куриная грудка, филе без кожи, сырое', 'Chicken, breast, boneless, skinless, raw'),
    '1105314': ('Банан спелый или слегка недозрелый, сырой, без кожуры', 'Bananas, ripe and slightly ripe, raw'),
}
if len(sys.argv) != 2: raise SystemExit(__doc__)
raw = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(raw).hexdigest() != EXPECTED: raise SystemExit('Unexpected archive SHA-256; review source and release before import')
with zipfile.ZipFile(io.BytesIO(raw)) as z:
    def rows(filename):
        matches = [n for n in z.namelist() if n.endswith('/' + filename)]
        if len(matches) != 1: raise ValueError('Unexpected archive layout: ' + filename)
        return list(csv.DictReader(io.TextIOWrapper(z.open(matches[0]), encoding='utf-8-sig', newline='')))
    food = {r['fdc_id']: r for r in rows('food.csv') if r['fdc_id'] in SELECTED and r['data_type'] == 'foundation_food'}
    units = {r['id']:r['unit_name'] for r in rows('nutrient.csv')}
    nutrient = {}
    for r in rows('food_nutrient.csv'):
        if r['fdc_id'] not in SELECTED or r['nutrient_id'] not in ('2047','1003','1004','1005','1051'): continue
        key = (r['fdc_id'],r['nutrient_id'])
        if key in nutrient: raise ValueError('Duplicate nutrient ' + str(key))
        if units.get(r['nutrient_id']) != ('KCAL' if r['nutrient_id'] == '2047' else 'G'): raise ValueError('Wrong unit')
        if not r['amount']: continue
        nutrient[key] = {'value':float(r['amount']), 'nutrientId':int(r['nutrient_id']), 'derivationId':r['derivation_id'] or None,
                         'min':float(r['min']) if r['min'] else None, 'max':float(r['max']) if r['max'] else None,
                         'dataPoints':int(r['data_points']) if r['data_points'] else None}
    result=[]
    for fid,(ru,en) in SELECTED.items():
        if fid not in food or food[fid]['description'] != en: raise ValueError('Food identity changed: ' + fid)
        vals={key:nutrient.get((fid,nid)) for key,nid in {'kcal':'2047','protein':'1003','fat':'1004','carbs':'1005','water':'1051'}.items()}
        if any(vals[k] is None for k in ('kcal','protein','fat','carbs')): raise ValueError('Missing nutrient: '+fid)
        result.append({'id':'usda-fdc-'+fid,'fdcId':fid,'nameRu':ru,'nameOriginal':en,'state':'сырой',
                       'basis':'per_100g_edible','market':'США; справочные значения, не этикетка бренда',
                       'publicationDate':food[fid]['publication_date'],'nutrients':vals})
output={'schemaVersion':1,'dataset':'USDA FoodData Central Foundation Foods','version':'2026-04-30',
        'license':'CC0-1.0','sourceUrl':'https://fdc.nal.usda.gov/','retrieval':'2026-12-07',
        'archiveSha256':EXPECTED,'records':result}
Path('src/usda-reference.json').write_text(json.dumps(output,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print('Imported',len(result),'explicitly selected source records; no legacy recipes mapped.')
