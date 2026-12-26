#!/usr/bin/env python3
"""抖音博主主页资料查询（通过 so.douyin.com 移动端搜索接口）。
用法: python3 douyin2.py "<博主名>"
输出：匹配到的抖音用户公开资料（昵称、抖音号、签名、粉丝数，以及 card_entries/display_info 中的年龄、所在地等展示字段）。
"""
import sys, os, re, json, subprocess, urllib.parse, tempfile

UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1'
CJ = '/tmp/dy_cookies.txt'


def curl(url, out=None, save_cookies=False):
    cmd = ['curl', '-sL', '--compressed', '-m', '25', '-A', UA]
    if save_cookies:
        cmd += ['-c', CJ]
    else:
        cmd += ['-b', CJ]
    cmd += ['-H', 'Referer: https://so.douyin.com/', '-H', 'Accept: */*']
    if out:
        cmd += ['-o', out, '-w', '%{http_code}']
        r = subprocess.run(cmd + [url], capture_output=True, text=True)
        return r.stdout.strip(), (open(out, encoding='utf-8', errors='ignore').read() if os.path.exists(out) else '')
    r = subprocess.run(cmd + [url], capture_output=True, text=True)
    return r.stdout


def init_cookie(kw):
    u = ('https://so.douyin.com/s?keyword=' + urllib.parse.quote(kw) +
         '&innerWidth=360&innerHeight=667&is_no_width_reload=1&reload_from=abnormal_wh_1&__client_abnormal=1')
    curl(u, out='/tmp/dy_init.html', save_cookies=True)


def search_users(kw, offset=0, count=10):
    base = 'https://so.douyin.com/aweme/v2/search/msite/discover/single/'
    params = {
        'aid': '581610', 'device_platform': 'webapp', 'offset': str(offset), 'count': str(count),
        'search_source': 'normal_search', 'need_filter_settings': '1', 'app_version': '290000',
        'version_code': '290000', 'version_name': '29.0.0', 'location_access': '0',
        'appTheme': 'light', 'webapp_platform': 'android', 'webapp_platform_version': '16.0.0',
        'keyword': kw, 'type': '1',
    }
    txt = curl(base + '?' + urllib.parse.urlencode(params))
    try:
        return json.loads(txt)
    except Exception:
        return {}


def norm(s):
    return re.sub(r'[\s@#🌸\u2600-\u27bf\U0001F300-\U0001FAFF_\-·.。!！?？()（）]', '', s or '')


def extract_users(d):
    out = []
    for b in d.get('business_data', []):
        data = b.get('data', {})
        rd = data.get('raw_data')
        if isinstance(rd, str):
            try:
                rd = json.loads(rd)
            except Exception:
                continue
        if not isinstance(rd, dict):
            continue
        ui = rd.get('user_info') or {}
        if ui.get('nickname'):
            out.append(ui)
    return out


def show(ui, full=False):
    print('NICKNAME:', ui.get('nickname'))
    print('  unique_id(抖音号):', ui.get('unique_id') or ui.get('short_id') or '(未设置)')
    print('  follower_count:', ui.get('follower_count'))
    print('  signature:', (ui.get('signature') or ui.get('signature_extra') or '')[:300])
    for k in ('card_entries', 'display_info', 'profile_signature_components', 'identity_labels',
              'personal_tag_list', 'type_label', 'custom_verify', 'enterprise_verify_reason'):
        v = ui.get(k)
        if v:
            print(f'  {k}:', json.dumps(v, ensure_ascii=False)[:1200])
    if full:
        # 打印其余可能含年龄/地区的非头像字段名
        for k, v in ui.items():
            if any(x in k.lower() for x in ('age', 'city', 'province', 'location', 'area', 'ip', 'region', 'birth', 'gender')):
                print(f'  {k}:', str(v)[:200])


def main():
    kw = ' '.join(sys.argv[1:]).strip()
    if not kw:
        print('usage: douyin2.py "<博主名>"'); return
    init_cookie(kw)
    tok = norm(kw)
    best = None
    seen = []
    for offset in (0, 10):
        users = []
        for attempt in range(4):
            d = search_users(kw, offset=offset, count=10)
            users = extract_users(d)
            if users:
                break
            import time
            time.sleep(1.5)
            init_cookie(kw)
        if not users:
            break
        for ui in users:
            n = norm(ui.get('nickname', ''))
            seen.append((ui.get('nickname'), ui.get('follower_count')))
            score = 0
            if n == tok:
                score = 3
            elif tok and tok in n:
                score = 2
            elif n and n in tok:
                score = 1
            if score and (best is None or score > best[0] or (score == best[0] and (ui.get('follower_count') or 0) > (best[1].get('follower_count') or 0))):
                best = (score, ui)
            # 记录所有匹配项，最后按粉丝数优先选择真实博主（避免同名小号）
            if score and (best is None or (ui.get('follower_count') or 0) > (best[1].get('follower_count') or 0) * 20):
                best = (max(score, 1), ui)
        if best and best[0] >= 3 and (best[1].get('follower_count') or 0) > 10000:
            break
    print('CANDIDATES:', json.dumps(seen, ensure_ascii=False))
    if not best:
        print('NO_MATCH'); return
    print('=== BEST MATCH ===')
    show(best[1], full=True)


if __name__ == '__main__':
    main()
