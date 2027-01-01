import json, math, os

D = '/home/user/WWH'  # raw OSM json location
LAT0, LON0 = 18.6382904, 73.7461948
M_LAT = 110540.0
M_LON = 111320.0 * math.cos(math.radians(LAT0))
LIMIT = 800.0
def proj(lat, lon): return (round((lon-LON0)*M_LON,1), round((LAT0-lat)*M_LAT,1))
def inbox(p): return abs(p[0])<=LIMIT and abs(p[1])<=LIMIT

DRIVE = {'motorway','trunk','primary','secondary','tertiary','unclassified','residential',
         'service','living_street','busway','motorway_link','trunk_link','primary_link',
         'secondary_link','tertiary_link','road'}
WIDTH = {'motorway':11,'trunk':10,'primary':8.5,'secondary':7,'tertiary':6,'residential':5,
         'service':3.6,'living_street':4,'busway':5,'unclassified':5}

roads_raw = json.load(open(D+'/roads.json'))['elements']
blds_raw  = json.load(open(D+'/buildings.json'))['elements']
areas_raw = json.load(open(D+'/areas.json'))['elements']
pois_raw  = json.load(open(D+'/pois.json'))['elements']

# ---- graph + road ribbons (carry name) ----
coord={}; adj={}; roads=[]
for w in roads_raw:
    hw=w['tags'].get('highway'); geom=w.get('geometry'); nds=w.get('nodes')
    if not geom or not nds or len(geom)<2: continue
    nm=w['tags'].get('name','')
    pts=[proj(g['lat'],g['lon']) for g in geom]
    run=[]
    for p in pts:
        if inbox(p): run.append(p)
        else:
            if len(run)>=2: roads.append({'p':run,'w':WIDTH.get(hw,4.5),'o':1 if w['tags'].get('oneway') in('yes','true','1') else 0,'nm':nm})
            run=[]
    if len(run)>=2: roads.append({'p':run,'w':WIDTH.get(hw,4.5),'o':1 if w['tags'].get('oneway') in('yes','true','1') else 0,'nm':nm})
    if hw not in DRIVE: continue
    for nid,p in zip(nds,pts):
        if inbox(p): coord[nid]=p
    for a,b in zip(nds,nds[1:]):
        if a in coord and b in coord:
            adj.setdefault(a,set()).add(b); adj.setdefault(b,set()).add(a)

def comp(s):
    seen={s}; st=[s]
    while st:
        n=st.pop()
        for m in adj.get(n,()):
            if m not in seen: seen.add(m); st.append(m)
    return seen
comps=[]; un=set(adj)
while un:
    s=next(iter(un)); c=comp(s); comps.append(c); un-=c
main=max(comps,key=len) if comps else set()
ids=[n for n in adj if n in main]
idx={n:i for i,n in enumerate(ids)}
nodes_xz=[coord[n] for n in ids]
neighbors=[sorted(idx[m] for m in adj[n] if m in idx) for n in ids]

# ---- buildings (carry name) ----
buildings=[]
for w in blds_raw:
    geom=w.get('geometry')
    if not geom or len(geom)<3: continue
    poly=[proj(g['lat'],g['lon']) for g in geom]
    if poly[0]==poly[-1]: poly=poly[:-1]
    if len(poly)<3: continue
    cx=sum(p[0] for p in poly)/len(poly); cz=sum(p[1] for p in poly)/len(poly)
    if not inbox((cx,cz)): continue
    t=w['tags']
    try: h=float(t.get('building:levels'))*3.2
    except: h=0
    if h<=0: h=8+(w['id']%5)*4
    nm=t.get('name','')
    if nm.lower() in ('building','yes',''): nm=''
    b={'poly':poly,'h':round(h,1)}
    if nm: b['nm']=nm
    buildings.append(b)

# ---- areas: green / water (polygons) ----
areas=[]
for w in areas_raw:
    geom=w.get('geometry')
    if not geom or len(geom)<3: continue
    poly=[proj(g['lat'],g['lon']) for g in geom]
    if poly[0]==poly[-1]: poly=poly[:-1]
    if len(poly)<3: continue
    cx=sum(p[0] for p in poly)/len(poly); cz=sum(p[1] for p in poly)/len(poly)
    if not inbox((cx,cz)): continue
    t=w['tags']
    if t.get('natural')=='water' or 'water' in t: kind='water'
    elif t.get('leisure') in ('pitch','playground'): kind='pitch'
    else: kind='green'
    # clip polygon points loosely to limit*1.1
    poly=[(max(-LIMIT,min(LIMIT,x)),max(-LIMIT,min(LIMIT,z))) for x,z in poly]
    areas.append({'poly':poly,'k':kind})

# ---- named POIs ----
CAT={'place_of_worship':'temple','bank':'bank','hospital':'hospital','clinic':'hospital',
     'restaurant':'food','fast_food':'food','cafe':'food','hotel':'hotel','school':'school',
     'college':'school','fuel':'fuel','pharmacy':'pharmacy','supermarket':'shop','mall':'shop'}
pois=[]
for n in pois_raw:
    if 'lat' not in n: continue
    p=proj(n['lat'],n['lon'])
    if not inbox(p): continue
    t=n['tags']; nm=t.get('name')
    if not nm: continue
    key=t.get('amenity') or t.get('shop') or t.get('tourism') or ''
    pois.append({'x':p[0],'z':p[1],'nm':nm[:28],'c':CAT.get(key,'poi')})

allx=[n[0] for n in nodes_xz]+[p[0] for b in buildings for p in b['poly']]
allz=[n[1] for n in nodes_xz]+[p[1] for b in buildings for p in b['poly']]
half=round(max(max(map(abs,allx)),max(map(abs,allz)))+25,1)
out={'meta':{'lat0':LAT0,'lon0':LON0,'half':half,'name':'Punawale, Pune'},
     'nodes':nodes_xz,'neighbors':neighbors,'roads':roads,'buildings':buildings,'areas':areas,'pois':pois}
json.dump(out,open(D+'/game/src/punawale.json','w'),separators=(',',':'))
print('nodes',len(nodes_xz),'roads',len(roads),'namedRoads',sum(1 for r in roads if r['nm']),
      'buildings',len(buildings),'namedB',sum(1 for b in buildings if b.get('nm')),
      'areas',len(areas),'pois',len(pois),'half',half)
print('KB', round(os.path.getsize(D+'/game/src/punawale.json')/1024,1))
