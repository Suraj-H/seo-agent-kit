"""Offline GSC triage for one exact host. Input is normalised as described in PILOT.md."""
import argparse
import csv
from datetime import date
from html import escape
import json
from pathlib import Path
import re
from urllib.parse import urlsplit


def origin(url):
    u = urlsplit(url)
    if (u.scheme not in ('http','https') or not u.hostname or u.username is not None
            or u.fragment or '#' in url or any(c.isspace() or ord(c)<32 for c in url)
            or chr(92) in url):
        raise ValueError('Expected an absolute page URL without credentials or fragment')
    return (u.scheme,u.hostname,u.port)


def load(folder):
    m = json.loads((folder/'periods.json').read_text(encoding='utf-8'))
    for key in ('property','revision','filters','site'):
        if not isinstance(m[key],str) or not m[key].strip():
            raise ValueError('Missing manifest value '+key)
    if m['label'] not in ('SYNTHETIC','AUTHORISED') or m['coverage'] not in ('partial','complete'):
        raise ValueError('Declare label and coverage')
    if (m['timezone'],m['type'],m['grain'])!=('America/Los_Angeles','web','page') or m['final'] is not True:
        raise ValueError('Require final GSC web page totals in Pacific time')
    a,b=[date.fromisoformat(v) for v in m['previous']]
    c,d=[date.fromisoformat(v) for v in m['current']]
    if not (a<=b<c<=d<date.fromisoformat(m['exported']) and b-a==d-c and a.weekday()==c.weekday()):
        raise ValueError('Expected equal, non-overlapping windows with matching weekdays before export')
    site=origin(m['site'])
    if urlsplit(m['site']).path not in ('','/') or urlsplit(m['site']).query:
        raise ValueError('Site must be an origin only')
    rows={}
    seen=set()
    with (folder/'pages.csv').open(encoding='utf-8-sig',newline='') as f:
        reader=csv.reader(f,strict=True)
        if next(reader,None)!=['window','scope','page','clicks','impressions']:
            raise ValueError('Column names or order do not match PILOT.md')
        for n,row in enumerate(reader,2):
            if len(row)!=5:
                raise ValueError(f'Invalid column count, row {n}')
            win,scope,page,clicks,impressions=row
            if win not in ('previous','current') or scope not in ('overall','generativeAi'):
                raise ValueError(f'Unknown window or scope, row {n}')
            if origin(page)!=site:
                raise ValueError(f'Different origin, row {n}')
            if not all(re.fullmatch('[0-9]{1,19}',v) and int(v) <= 2**63-1 for v in (clicks,impressions)):
                raise ValueError(f'Non-negative 64-bit integer required, row {n}')
            key=(win,scope)
            values=rows.setdefault(page,{})
            if key in values:
                raise ValueError(f'Duplicate page key, row {n}')
            if scope=='generativeAi' and (a if win=='previous' else c)<date(2026,5,18):
                raise ValueError('AI window predates reporting availability')
            seen.add(key)
            values[key]=(int(clicks),int(impressions),n)
    if not all((w,'overall') in seen for w in ('previous','current')):
        raise ValueError('Require overall rows for both windows')
    return m,rows


def compare(rows):
    output=[]
    for page,values in rows.items():
        def pair(win,scope):
            v=values.get((win,scope))
            if v is None:
                return None
            clicks,impressions,n=v
            return dict(clicks=clicks,impressions=impressions,row=n,
                        ctr=clicks/impressions if impressions else None)
        p,q=[pair(w,'overall') for w in ('previous','current')]
        x,y=[pair(w,'generativeAi') for w in ('previous','current')]
        issue=None
        if not p or not q:
            issue='Missing overall comparison'
        for base,ai in ((p,x),(q,y)):
            if ai and base and (ai['clicks']>base['clicks'] or ai['impressions']>base['impressions']):
                issue='Check AI and overall scopes'
        if any(t and t['clicks'] > t['impressions'] for t in (p,q,x,y)):
            issue='Check impressions'
        loss=None if issue else p['clicks']-q['clicks']
        label=issue or ('Review decline' if loss>0 else 'No decline')
        output.append(dict(page=page,previous=p,current=q,ai_previous=x,ai_current=y,
                           loss=loss,status=label))
    return sorted(output,key=lambda r:(r['loss'] is None,-(r['loss'] or 0),r['page']))


def render(meta,data):
    def cell(v):
        if v is None:
            return 'Unknown'
        rate='N/A' if v['ctr'] is None else f"{v['ctr']:.2%}"
        return f"{v['clicks']:,} / {v['impressions']:,}<br>{rate} · row {v['row']}"
    def row(r):
        counts=''.join('<td>'+cell(r[k])+'</td>' for k in ('previous','current','ai_previous','ai_current'))
        loss='—' if r['loss'] is None else str(r['loss'])
        return f"<tr><td>{escape(r['page'])}</td>{counts}<td>{loss}</td><td>{escape(r['status'])}</td></tr>"
    count=sum(r['status']=='Review decline' for r in data)
    skipped=sum(r['loss'] is None for r in data)
    return """<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>Weekly page review</title><style>
body{font:16px/1.55 system-ui,sans-serif;color:#153348;margin:4%;max-width:1350px}
b{background:#daefe6;padding:6px;color:#16563c}h1{font-size:2rem;margin-bottom:0}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{padding:10px;border-bottom:1px solid #ccd8df;text-align:left;min-width:95px}
th{background:#173a50;color:white}td:first-child{max-width:245px;overflow-wrap:anywhere}
section{overflow:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef4f8;padding:14px}
@media print{body{margin:0}section{overflow:visible}td,th{min-width:0;font-size:10px;padding:4px}}
</style><body><b>""" +escape(meta['label'])+' · '+escape(meta['coverage'].upper())+""" COVERAGE</b>
<h1>Which page needs a review?</h1><p>""" + str(count)+' declines · '+str(skipped)+' excluded · '+str(len(data))+""" unique URLs</p>
<p>""" + ' → '.join(' to '.join(escape(v) for v in meta[k]) for k in ('previous','current'))+"""
</p><p>Each cell shows clicks / impressions, CTR and the source CSV row. Loss = previous minus current.
Google AI is part of overall. Unknown data stays unknown. A decline alone cannot justify an edit.</p>
<section><table><thead><tr><th>Page</th><th>Previous</th><th>Current</th><th>AI previous</th>
<th>AI current</th><th>Click loss</th><th>Decision cue</th></tr></thead><tbody>"""+''.join(map(row,data))+"""
</tbody></table></section><h2>Before editing</h2><p>Check query mix, seasonality, device changes, tracking and redirects.
Inspect the actual page. Record the question, exact passage, alternative explanation, decision and follow-up in the review template.</p>
<h2>Source manifest</h2><pre>"""+escape(json.dumps(meta,indent=2,ensure_ascii=False))+"""</pre></body></html>"""


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    parser.add_argument('output',type=Path,help='New .html or .json file')
    args=parser.parse_args()
    try:
        m,rows=load(args.folder)
        data=compare(rows)
        if args.output.suffix not in ('.html','.json'):
            raise ValueError('Choose .html or .json')
        result=render(m,data) if args.output.suffix=='.html' else json.dumps(dict(manifest=m,pages=data),indent=2)
        with args.output.open('x',encoding='utf-8') as f:
            f.write(result)
        print(f"{len(data)} pages. Declared source: {m['label']}. No network calls.")
    except (ValueError,KeyError,TypeError,OSError,csv.Error) as e:
        parser.error(str(e))
