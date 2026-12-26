#!/usr/bin/env python3
"""抖音博主主页公开信息查询（年龄/所在地/抖音号/简介）。
思路：
 1) 头条搜索 "<博主名> 抖音 年龄 所在地" / "<博主名> 热浪数据"，从第三方数据站(热浪数据等)摘要里提取 "N岁 + 城市"；
 2) 若给出/搜到抖音号(unique_id)，直接调用 iesdouyin 用户信息 API 校验昵称、简介、粉丝数；
 3) 也可用 --uid <抖音号> 直接查。
用法: python3 douyin.py "<博主名>" [--uid unique_id]
"""
import sys, re, html, json, subprocess, urllib.parse

UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
MUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'


def fetch(url, ua=UA):
    return subprocess.run(['curl', '-sL', '--compressed', '-m', '30', '-A', ua, url],
                          capture_output=True, text=True).stdout


def clean(s):
    s = re.sub(r'<[^>]+>', ' ', s)
    s = html.unescape(s)
    return re.sub(r'\s+', ' ', s).strip()


def tsearch_text(q):
    h = fetch('https://so.toutiao.com/search?keyword=' + urllib.parse.quote(q))
    body = clean(re.sub(r'<script[\s\S]*?</script>|<style[\s\S]*?</style>', '', h))
    return body


def user_info(uid):
    d = fetch('https://www.iesdouyin.com/web/api/v2/user/info/?unique_id=' + urllib.parse.quote(uid), MUA)
    try:
        j = json.loads(d)
        u = j.get('user_info') or {}
        return u
    except Exception:
        return {}


def main():
    args = sys.argv[1:]
    uid = ''
    if '--uid' in args:
        i = args.index('--uid')
        uid = args[i + 1]
        args = args[:i] + args[i + 2:]
    name = ' '.join(args).strip()
    if not name:
        print('usage: douyin.py "<博主名>" [--uid unique_id]'); return
    print('TARGET:', name)
    # 1) 第三方数据站摘要（热浪数据等会直接给 "分类：美食 20岁 成都市"）
    for q in [f'{name} 抖音 年龄 所在地', f'{name} 热浪数据', f'{name} 抖音 主页 年龄']:
        body = tsearch_text(q)
        # 抓取含 "岁" 或 城市 的片段
        for m in re.finditer(r'(\d{1,2}\s*岁)', body):
            seg = body[max(0, m.start() - 120):m.start() + 160]
            print('EVIDENCE[%s]:' % q, seg)
        # 抓取抖音号
        for m in re.finditer(r'抖音号[:：]\s*([A-Za-z0-9_.\-]+)', body):
            cand = m.group(1)
            if not uid:
                uid = cand
            print('FOUND unique_id:', cand)
    # 2) 直接查抖音用户信息
    if uid:
        u = user_info(uid)
        if u:
            print('DOUYIN_USER:', json.dumps({k: u.get(k) for k in ['nickname', 'unique_id', 'signature', 'aweme_count', 'mplatform_followers_count', 'enterprise_verify_reason']}, ensure_ascii=False))
    else:
        print('未找到抖音号；可尝试用头条搜索 "<博主名> 抖音" 找 iesdouyin 视频页，再从作者信息拿 unique_id')


if __name__ == '__main__':
    main()
