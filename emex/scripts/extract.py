import re, html, json, sys, os
raw = sys.argv[1]; out = sys.argv[2]
idx = open(f'{raw}/projects.html').read()
def clean(s): return html.unescape(re.sub(r'<[^>]+>', '', s)).strip()
# visual items: project-id -> thumbnail (500w variant if available)
thumbs = {}
for m in re.finditer(r'project-overview__visual__item" data-project-id="(\d+)">(.*?)</div>', idx, re.S):
    pid, block = m.groups()
    src = re.search(r'src="([^"]+)"', block)
    s500 = re.search(r'(https://[^ "]+-500x700\.\w+) 500w', block)
    if src: thumbs.setdefault(pid, (s500 or src).group(1))
projects = []
for m in re.finditer(r'<(a|div) (?:href="([^"]+)" )?class="project-overview__list__item([^"]*)" data-project-id="(\d+)">(.*?)</\1>', idx, re.S):
    _, href, cls, pid, block = m.groups()
    cols = [clean(c) for c in re.findall(r'<span>(.*?)</span>', block, re.S)]
    if not href: continue  # confidential entries have no page/text
    slug = href.rstrip('/').split('/')[-1]
    if any(p['slug'] == slug for p in projects): continue
    page = open(f'{raw}/pages/{slug}.html').read()
    pg = re.sub(r'<script.*?</script>|<style.*?</style>', '', page, flags=re.S)
    imgs = []
    for im in re.findall(r'<img[^>]+>', pg):
        s = re.search(r'src="(https://modemworks.com/wp-content/uploads/[^"]+)"', im)
        if not s: continue
        s800 = re.search(r'(https://[^ "]+-800x\d+\.\w+) 800w', im)
        u = (s800 or s).group(1)
        if u not in imgs: imgs.append(u)
    lines = [l.strip() for l in html.unescape(re.sub(r'<[^>]+>', '\n', pg)).split('\n') if l.strip()]
    title = cols[0]
    try:
        start = lines.index(title, 3) + 1
    except ValueError:
        start = 5
    end = lines.index('Newsletter') if 'Newsletter' in lines else len(lines)
    body = lines[start:end]
    # credits block: after last repeat of title, "Role: name" lines
    if title in body:
        k = len(body) - 1 - body[::-1].index(title)
        desc, credits = body[:k], body[k+1:]
    else:
        desc, credits = [l for l in body if not re.match(r'^[^.]{1,40}:', l)], [l for l in body if re.match(r'^[^.]{1,40}:', l)]
    projects.append(dict(id=pid, slug=slug, url=href, title=title, client=cols[1], discipline=cols[2],
                         year=cols[3], archived='archived' in cls, thumb=thumbs.get(pid), images=imgs[:8],
                         description='\n'.join(desc), credits=credits))
json.dump(projects, open(out, 'w'), indent=1, ensure_ascii=False)
for p in projects: print(p['year'], p['title'], '|', p['client'], '|', p['discipline'], '|', len(p['description']), 'chars', len(p['images']), 'imgs', bool(p['thumb']))
