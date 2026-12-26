"""Local design experiment. Run with Python 3.10+ and SQLite. No network or customer data."""
import sqlite3, time, statistics, math, sys, platform, random, argparse

# Daily page-level metrics for a single synthetic property. The task is to find the
# ten largest absolute click losses between fixed windows, with complete paired data.
READ = """
SELECT page, sum(CASE WHEN day<28 THEN clicks ELSE 0 END) AS previous,
       sum(CASE WHEN day>=28 THEN clicks ELSE 0 END) AS current,
       sum(CASE WHEN day<28 THEN clicks ELSE -clicks END) AS loss
FROM daily WHERE org=? AND site=? AND day BETWEEN 0 AND 55
GROUP BY page HAVING count(*)=56 AND loss>0
ORDER BY loss DESC,page LIMIT 10"""
SAVE = "INSERT INTO top_pages " + READ.replace("SELECT page", "SELECT 1,1,page")
FAST = """SELECT page,previous,current,loss FROM top_pages
WHERE org=? AND site=? ORDER BY loss DESC,page LIMIT 10"""
def millis(call):
    t = time.perf_counter_ns()
    result = call()
    return (time.perf_counter_ns()-t)/1e6, result
def p95(x):
    return sorted(x)[math.ceil(.95*len(x))-1]
def run(n,reps):
    con = sqlite3.connect(':memory:')
    with con:
        con.execute("""CREATE TABLE daily(org INT,site INT,page INT,day INT,clicks INT,
                    PRIMARY KEY(org,site,page,day)) WITHOUT ROWID""")
        con.execute("""CREATE TABLE top_pages(org INT,site INT,page INT,previous INT,current INT,loss INT,
                    PRIMARY KEY(org,site,loss DESC,page)) WITHOUT ROWID""")
        rng=random.Random(1234)
        con.executemany("INSERT INTO daily VALUES (1,1,?,?,?)",
            ((page,d,rng.randrange(0,80)+(page%9 if d<28 else 0)) for page in range(n) for d in range(56)))
        # A second organization has a page with a large drop. It must never appear.
        con.executemany("INSERT INTO daily VALUES (2,1,0,?,?)",((d,10000 if d<28 else 0) for d in range(56)))
    def refresh():
        with con:
            con.execute("DELETE FROM top_pages WHERE org=1 AND site=1")
            con.execute(SAVE,(1,1))
    def read(q):
        return con.execute(q,(1,1)).fetchall()
    refresh()
    expected=read(READ)
    assert len(expected)==10 and expected==read(FAST) and expected[0][-1]<5000
    a,b,c=[],[],[]
    for i in range(reps):
        c.append(millis(refresh)[0])
        for q,results in ([(READ,a),(FAST,b)] if i%2 else [(FAST,b),(READ,a)]):
            elapsed,rows=millis(lambda:read(q))
            assert rows==expected
            results.append(elapsed)
    # Time complete batches. Include the cost of refreshing the snapshot once
    # per batch. No HTTP, network, authentication or browser is involved.
    def batch(use_snapshot,k):
        if use_snapshot: refresh()
        for _ in range(k):
            if read(FAST if use_snapshot else READ)!=expected:
                raise ValueError("mismatch")
    print(f"\n{n} pages, {n*56:,} target rows")
    for k in ((1,10,200) if n==1000 else (1,10)):
        timings={False:[],True:[]}
        for i in range(7):
            for mode in (bool(i%2),not bool(i%2)):
                timings[mode].append(millis(lambda:batch(mode,k))[0])
        direct,prepared=map(statistics.median,timings.values())
        print(f"Measured {k:3d} read(s), 7 paired batches, median direct={direct:.3f} ms, build + read={prepared:.3f} ms, {direct/prepared:.2f}x")
    # Corrected source data makes a snapshot stale. Refresh must replace the ranking.
    with con:
        con.execute("UPDATE daily SET clicks=clicks+5000 WHERE org=1 AND page=? AND day=0",(n-1,))
    assert read(READ)!=read(FAST)
    refresh()
    assert read(READ)==read(FAST)
    print(f"Matched output each time. Staleness and refresh verified.")
    for label,t in [('aggregate',a),('read snapshot',b),('build snapshot',c)]:
        print(f"{label:16s} median={statistics.median(t):.6f} ms  p95={p95(t):.6f} ms")
    x,y,z=map(statistics.median,(a,b,c))
    print(f"Read only ratio {x/y:.1f}x. Below are modeled batch ratios including one build.")
    for k in (1,10,100,1000):
        print(f"{k:4d} identical reads per update: {k*x/(z+k*y):.3f}x")
    for overhead in (1,10,50):
        print(f"Scenario with {overhead} ms other work per request, snapshot ready: {(x+overhead)/(y+overhead):.3f}x")
    con.close()
def checks():
    # Counterexamples only. These assertions do not test production systems.
    assert 100+20==120 and (120-100)==20 # AI clicks are already in total
    assert (1/1+9/99)/2 > .54 and (1+9)/(1+99)==.1
    assert 100*4*30==12000 and 25*1*4==100
    # Stable provider-specific rates with a different mix of successful observations
    assert (8+2)/(10+10)==.5 and (8+0)/(10+0)==.8
    db=sqlite3.connect(':memory:')
    db.executescript("""CREATE TABLE q(page,query,clicks); CREATE TABLE ga(page,sessions);
    INSERT INTO q VALUES ('/p','x',2),('/p','y',3),('/p','z',4);
    INSERT INTO ga VALUES ('/p',40);""")
    assert db.execute("SELECT sum(sessions) FROM ga JOIN q USING(page)").fetchone()[0]==120
    assert db.execute("SELECT sum(sessions) FROM ga JOIN (SELECT page,sum(clicks) FROM q GROUP BY page) USING(page)").fetchone()[0]==40
    db.close()
    print('Arithmetic and join examples passed.')
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reps',type=int,default=31)
    args=parser.parse_args()
    if args.reps<1: parser.error('Use at least one repeat')
    print(platform.machine(),sys.version.split()[0],"SQLite",sqlite3.sqlite_version, "repeats",args.reps)
    checks()
    for pages in (100,1000,5000): run(pages,args.reps)
