const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json' };

function fetch(url, extraHeaders = {}) {
    return new Promise((resolve, reject) => {
        const mod = url.startsWith('https') ? https : http;
        const headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            'Accept': 'application/json, text/plain, */*',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'Accept-Encoding': 'identity',
            'Cache-Control': 'no-cache',
            ...extraHeaders
        };
        const req = mod.get(url, { headers, timeout: 10000 }, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                return fetch(res.headers.location, extraHeaders).then(resolve, reject);
            }
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => resolve(data));
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
    });
}

async function fetchWithRetry(url, extraHeaders = {}, retries = 1) {
    for (let i = 0; i <= retries; i++) {
        try {
            return await fetch(url, extraHeaders);
        } catch (e) {
            if (i === retries) throw e;
        }
    }
}

// 各平台热搜获取函数
async function getWeibo() {
    try {
        const raw = await fetchWithRetry('https://weibo.com/ajax/side/hotSearch', { Referer: 'https://weibo.com/' });
        const data = JSON.parse(raw);
        return (data.data?.realtime || []).slice(0, 30).map(item => ({
            title: item.note || item.word,
            hot: item.num || 0,
            platform: '微博'
        }));
    } catch (e) { console.error('微博获取失败:', e.message); return []; }
}

async function getBaidu() {
    try {
        const raw = await fetchWithRetry('https://top.baidu.com/api/board?platform=wise&tab=realtime');
        const data = JSON.parse(raw);
        return (data.data?.cards?.[0]?.content || []).slice(0, 30).map(item => ({
            title: item.word || item.query,
            hot: parseInt(item.hotScore) || 0,
            platform: '百度'
        }));
    } catch (e) { console.error('百度获取失败:', e.message); return []; }
}

async function getZhihu() {
    try {
        const raw = await fetchWithRetry('https://api.zhihu.com/topstory/hot-lists/total?limit=30');
        const data = JSON.parse(raw);
        return (data.data || []).slice(0, 30).map(item => ({
            title: item.target?.title || '',
            hot: item.detail_text ? parseInt(item.detail_text) : 0,
            platform: '知乎',
            desc: (item.target?.excerpt || '').substring(0, 200)
        }));
    } catch (e) { console.error('知乎获取失败:', e.message); return []; }
}

async function getToutiao() {
    try {
        const raw = await fetchWithRetry('https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc');
        const data = JSON.parse(raw);
        return (data.data || []).slice(0, 30).map(item => ({
            title: item.Title || '',
            hot: parseInt(item.HotValue) || 0,
            platform: '头条'
        }));
    } catch (e) { console.error('头条获取失败:', e.message); return []; }
}

async function getBilibili() {
    try {
        const raw = await fetchWithRetry('https://api.bilibili.com/x/web-interface/search/square?limit=30');
        const data = JSON.parse(raw);
        const list = data.data?.trending?.list || [];
        return list.slice(0, 30).map(item => ({
            title: item.keyword || item.show_name || '',
            hot: item.heat_score || 0,
            platform: 'B站'
        }));
    } catch (e) { console.error('B站获取失败:', e.message); return []; }
}

async function getDouyin() {
    try {
        const raw = await fetchWithRetry('https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1', { Referer: 'https://www.douyin.com/' });
        const data = JSON.parse(raw);
        return (data.data?.word_list || []).slice(0, 30).map(item => ({
            title: item.word || '',
            hot: parseInt(item.hot_value) || 0,
            platform: '抖音'
        }));
    } catch (e) { console.error('抖音获取失败:', e.message); return []; }
}

// 交叉验证：找出在多个平台同时出现的话题
const BLACKLIST = ['新闻联播', '天气预报', '焦点访谈', '朝闻天下', '新闻直播间', '今日说法', '正在直播', '晚间新闻'];
function isBlacklisted(title) {
    return BLACKLIST.some(kw => title.includes(kw));
}

function crossValidate(platformResults) {
    const allTopics = [];
    for (const results of platformResults) {
        for (const item of results) {
            if (item.title && !isBlacklisted(item.title)) allTopics.push(item);
        }
    }

    const groups = [];
    const used = new Set();

    for (let i = 0; i < allTopics.length; i++) {
        if (used.has(i)) continue;
        const group = { titles: [allTopics[i].title], platforms: new Set([allTopics[i].platform]), totalHot: allTopics[i].hot, items: [allTopics[i]] };

        for (let j = i + 1; j < allTopics.length; j++) {
            if (used.has(j)) continue;
            if (allTopics[j].platform === allTopics[i].platform) continue;
            if (isSimilar(allTopics[i].title, allTopics[j].title)) {
                group.titles.push(allTopics[j].title);
                group.platforms.add(allTopics[j].platform);
                group.totalHot += allTopics[j].hot;
                group.items.push(allTopics[j]);
                used.add(j);
            }
        }
        used.add(i);
        groups.push(group);
    }

    groups.sort((a, b) => {
        if (b.platforms.size !== a.platforms.size) return b.platforms.size - a.platforms.size;
        return b.totalHot - a.totalHot;
    });

    return groups.slice(0, 5).map((g, i) => {
        const desc = g.items.map(it => it.desc).find(d => d && d.length > 10) || '';
        return {
            rank: i + 1,
            title: g.titles[0],
            platforms: Array.from(g.platforms),
            platformCount: g.platforms.size,
            totalHot: g.totalHot,
            variants: g.titles,
            desc
        };
    });
}

function isSimilar(a, b) {
    a = a.replace(/[#\s，。！？、""''：；【】（）]/g, '').toLowerCase();
    b = b.replace(/[#\s，。！？、""''：；【】（）]/g, '').toLowerCase();
    if (a.length < 2 || b.length < 2) return false;
    if (a.includes(b) || b.includes(a)) return true;
    const keywords = extractKeywords(a);
    let matchCount = 0;
    for (const kw of keywords) {
        if (b.includes(kw)) matchCount++;
    }
    return matchCount >= Math.max(2, keywords.length * 0.4);
}

function extractKeywords(text) {
    const keywords = new Set();
    for (let len = 3; len <= Math.min(6, text.length); len++) {
        for (let i = 0; i <= text.length - len; i++) {
            keywords.add(text.substring(i, i + len));
        }
    }
    return Array.from(keywords);
}

http.createServer(async (req, res) => {
    if (req.url === '/api/hotlist') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        try {
            const results = await Promise.allSettled([
                getWeibo(), getBaidu(), getZhihu(), getToutiao(), getBilibili(), getDouyin()
            ]);

            const platformResults = results.map(r => r.status === 'fulfilled' ? r.value : []);
            const platformNames = ['微博', '百度', '知乎', '头条', 'B站', '抖音'];
            const platformStatus = results.map((r, i) => ({
                name: platformNames[i],
                success: r.status === 'fulfilled' && r.value.length > 0,
                count: r.status === 'fulfilled' ? r.value.length : 0
            }));

            const hotlist = crossValidate(platformResults);

            // 当交叉验证结果不足时，回退展示单平台热点
            let fallback = [];
            if (hotlist.length < 3) {
                const allTopics = [];
                for (const items of platformResults) {
                    for (const item of items) {
                        if (item.title && !isBlacklisted(item.title)) {
                            allTopics.push(item);
                        }
                    }
                }
                allTopics.sort((a, b) => (b.hot || 0) - (a.hot || 0));
                const existingTitles = new Set(hotlist.map(h => h.title));
                let rank = hotlist.length + 1;
                for (const item of allTopics) {
                    if (existingTitles.has(item.title)) continue;
                    fallback.push({
                        rank: rank++,
                        title: item.title,
                        platforms: [item.platform],
                        platformCount: 1,
                        totalHot: item.hot || 0,
                        variants: [item.title],
                        desc: item.desc || '',
                        isFallback: true
                    });
                    existingTitles.add(item.title);
                    if (fallback.length >= 10 - hotlist.length) break;
                }
            }

            res.end(JSON.stringify({
                success: true,
                time: new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
                platforms: platformStatus,
                hotlist,
                fallback
            }));
        } catch (e) {
            res.end(JSON.stringify({ success: false, error: e.message }));
        }
        return;
    }

    // 静态文件
    const filePath = path.join(__dirname, 'public', req.url === '/' ? 'index.html' : req.url);
    const ext = path.extname(filePath);
    fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'text/plain; charset=utf-8' });
        res.end(data);
    });
}).listen(3001, () => console.log('HotNews server running on port 3001'));
