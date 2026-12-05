/* TradingView-style market chart controls and studies, rendered with Lightweight Charts. */
(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];
  const TF_LABEL = { M1: '1m', M5: '5m', M15: '15m', M30: '30m', H1: '1h', H4: '4h', D1: '1D', W1: '1W', MN1: '1M' };
  const TF_MIN = { M1: 1, M5: 5, M15: 15, M30: 30, H1: 60, H4: 240, D1: 1440, W1: 10080, MN1: 43200 };
  const COLORS = ['#2962ff', '#ff6d00', '#7b1fa2', '#00897b', '#ef5350', '#455a64'];
  const TYPES = ['Candles', 'Bars', 'Hollow candles', 'Line', 'Area', 'Baseline', 'Heikin Ashi'];
  const STUDIES = [
    ['Volume', 'overlay'], ['Moving Average', 'overlay'], ['Exponential Moving Average', 'overlay'],
    ['Bollinger Bands', 'overlay'], ['VWAP', 'overlay'], ['Donchian Channels', 'overlay'], ['Keltner Channels', 'overlay'],
    ['RSI', 'pane'], ['MACD', 'pane'], ['ATR', 'pane'], ['Stochastic', 'pane'], ['CCI', 'pane'],
    ['Williams %R', 'pane'], ['Rate of Change', 'pane'], ['Momentum', 'pane'], ['On-Balance Volume', 'pane'], ['ADX', 'pane']
  ];
  const state = { tf: 'M5', type: 'Candles', chart: null, candle: null, raw: [], normalized: [], panes: [], studies: [], drawings: [], pending: null,
    tool: 'cursor', magnet: false, locked: false, hidden: false, keepDrawing: false, selectedDrawing: null, selectedDrawingAnchor:null, selectedZoneId:null, selectedZoneAnchor:null, zoneDrag:null, dragDrawing: null, drawGesture:null, drawCursor:null, pathPreview:null, textEditor:null, showZones: false, showManualZones: true, showImportantZones: true, showObFvg: false, showLiquidity: false, showLevels: false, showEvents: true, showTradeMarkers:false, showOpenTrades:false,
    structureCache: {}, zoneOverlayCache:null, obFvgOverlayCache:null, overlayFrame:0, drawingFrame:0, dataKey: '', lastUpdate: '', quoteLine: null, volume: null, resize: null, redoStack: [], sidePanel:null, alerts:[], tradeTab:'open', tradeQuery:'' };
  const timeFrom = s => Math.floor(Date.parse(s) / 1000);
  const istTime = t => new Date(Number(t) * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const priceFmt = n => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const chartView = { tf: 'M1', hours: 24 };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const storeKey = () => `tv-chart:${window.tvInstrument || 'CHART'}`;

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(storeKey()) || '{}');
      if (saved.tf && TF_MIN[saved.tf]) state.tf = saved.tf;
      if (TYPES.includes(saved.type)) state.type = saved.type;
      state.studies = Array.isArray(saved.studies) ? saved.studies.filter(x => STUDIES.some(s => s[0] === x.name)) : [];
      state.drawings = Array.isArray(saved.drawings) ? saved.drawings : [];
      state.drawings.forEach((d, i) => { if (!d.id) d.id = `drawing-${Date.now()}-${i}`; });
      state.magnet = saved.magnet===true?1:Math.max(0,Math.min(2,Number(saved.magnet)||0)); state.keepDrawing = !!saved.keepDrawing;
      state.alerts=Array.isArray(saved.alerts)?saved.alerts:[];
      if(saved.zoneDisplayVersion>=4&&typeof saved.showZones==='boolean')state.showZones=saved.showZones;
      if(typeof saved.showManualZones==='boolean')state.showManualZones=saved.showManualZones;
      if(typeof saved.showImportantZones==='boolean')state.showImportantZones=saved.showImportantZones;
      if(saved.zoneDisplayVersion>=3&&typeof saved.showObFvg==='boolean')state.showObFvg=saved.showObFvg; [['showLiquidity','showLiquidity']].forEach(([key,field])=>{if(typeof saved[key]==='boolean')state[field]=saved[key];});
      if(typeof saved.showTradeMarkers==='boolean')state.showTradeMarkers=saved.showTradeMarkers;
      if(typeof saved.showOpenTrades==='boolean')state.showOpenTrades=saved.showOpenTrades;
    } catch (_) { /* local chart preferences are optional */ }
  }
  function savePrefs() {
    try { localStorage.setItem(storeKey(), JSON.stringify({ tf: state.tf, type: state.type, studies: state.studies.map(({name,color,length,smooth,mult})=>({name,color,length,smooth,mult})), drawings: state.drawings, magnet: state.magnet, keepDrawing: state.keepDrawing, alerts:state.alerts,zoneDisplayVersion:4,showZones:state.showZones,showManualZones:state.showManualZones,showImportantZones:state.showImportantZones,showObFvg:state.showObFvg,showLiquidity:state.showLiquidity,showLevels:state.showLevels,showEvents:state.showEvents,showTradeMarkers:state.showTradeMarkers,showOpenTrades:state.showOpenTrades })); }
    catch (_) { /* browser storage may be disabled */ }
  }
  const layoutKey=()=>`tv-layouts:${window.tvInstrument||'CHART'}`;
  function readLayouts(){
    try{const x=JSON.parse(localStorage.getItem(layoutKey())||'[]');return Array.isArray(x)?x.filter(v=>v&&typeof v.name==='string'&&v.state):[];}
    catch(_){return[];}
  }
  function paintLayoutOptions(){
    const select=$('#tv-layout-list');if(!select)return;const selected=select.value;
    select.innerHTML='<option value="">Choose layout</option>'+readLayouts().map((x,i)=>`<option value="${i}">${esc(x.name)}</option>`).join('');
    if([...select.options].some(o=>o.value===selected))select.value=selected;
  }
  function saveLayout(){
    const input=$('#tv-layout-name'),name=String(input?.value||'').trim();
    if(!name){input?.focus();input?.setCustomValidity('Enter a name for this layout.');input?.reportValidity();return;}
    input.setCustomValidity('');
    const layouts=readLayouts(),existing=layouts.findIndex(x=>x.name.toLowerCase()===name.toLowerCase());
    const snapshot={tf:state.tf,type:state.type,studies:state.studies.map(({name,color,length,smooth,mult})=>({name,color,length,smooth,mult})),drawings:cloneDrawings(),magnet:state.magnet,keepDrawing:state.keepDrawing,locked:state.locked,hidden:state.hidden,scaleMode:$('#tv-scale-mode').value,gridVisible:$('#tv-grid-visible').checked,crosshairVisible:$('#tv-crosshair-visible').checked,showZones:state.showZones,showManualZones:state.showManualZones,showImportantZones:state.showImportantZones,showObFvg:state.showObFvg,showLiquidity:state.showLiquidity,showLevels:state.showLevels,showEvents:state.showEvents,showTradeMarkers:state.showTradeMarkers,showOpenTrades:state.showOpenTrades};
    const entry={name,state:snapshot,updatedAt:Date.now()};if(existing>=0)layouts[existing]=entry;else layouts.push(entry);
    try{localStorage.setItem(layoutKey(),JSON.stringify(layouts));paintLayoutOptions();$('#tv-layout-list').value=String(existing>=0?existing:layouts.length-1);input.value='';}
    catch(_){window.alert('Could not save this layout in browser storage.');}
  }
  function loadLayout(){
    const index=Number($('#tv-layout-list')?.value),layout=readLayouts()[index],saved=layout?.state;if(!saved)return;
    clearStudies();
    state.tf=TF_MIN[saved.tf]?saved.tf:state.tf;state.type=TYPES.includes(saved.type)?saved.type:state.type;
    state.studies=Array.isArray(saved.studies)?saved.studies.filter(x=>STUDIES.some(s=>s[0]===x.name)).map(x=>({...x,series:[]})):[];
    state.drawings=Array.isArray(saved.drawings)?saved.drawings:[];state.magnet=Math.max(0,Math.min(2,Number(saved.magnet)||0));state.keepDrawing=!!saved.keepDrawing;state.locked=!!saved.locked;state.hidden=!!saved.hidden;
    for(const key of ['showZones','showManualZones','showImportantZones','showObFvg','showLiquidity','showTradeMarkers','showOpenTrades'])if(typeof saved[key]==='boolean')state[key]=saved[key];
    chartView.tf=state.tf;chartView.hours=24;state.pending=null;
    $$('[data-tv-tf]').forEach(b=>b.classList.toggle('active',b.dataset.tvTf===state.tf));
    [['tv-show-zones','showZones'],['tv-show-manual-zones','showManualZones'],['tv-show-important-zones','showImportantZones'],['tv-show-obfvg','showObFvg'],['tv-show-liquidity','showLiquidity'],['tv-show-trade-markers','showTradeMarkers'],['tv-show-open-trades','showOpenTrades']].forEach(([id,key])=>{const el=$(`#${id}`);if(el)el.checked=state[key];});
    $('#tv-hide-drawings').classList.toggle('active',state.hidden);$('#tv-lock-drawings').classList.toggle('active',state.locked);$('#tv-keep-drawing').classList.toggle('active',state.keepDrawing);
    if(saved.scaleMode!=null){$('#tv-scale-mode').value=String(saved.scaleMode);state.chart.priceScale('right').applyOptions({mode:Number(saved.scaleMode)});}
    const theme=themeOptions();$('#tv-grid-visible').checked=saved.gridVisible!==false;state.chart.applyOptions({grid:{vertLines:{color:saved.gridVisible===false?'rgba(0,0,0,0)':theme.grid},horzLines:{color:saved.gridVisible===false?'rgba(0,0,0,0)':theme.grid}},crosshair:{mode:saved.crosshairVisible===false?LightweightCharts.CrosshairMode.Hidden:LightweightCharts.CrosshairMode.Normal}});$('#tv-crosshair-visible').checked=saved.crosshairVisible!==false;
    state.studySignature='';state.appliedType=null;savePrefs();renderMain(window.tvData,true);drawTradeMarkers(window.tvData);drawOverlays();
  }
  function deleteLayout(){
    const select=$('#tv-layout-list'),index=Number(select?.value),layouts=readLayouts();if(!Number.isInteger(index)||!layouts[index])return;
    if(!window.confirm(`Delete the saved layout “${layouts[index].name}”?`))return;
    layouts.splice(index,1);localStorage.setItem(layoutKey(),JSON.stringify(layouts));paintLayoutOptions();
  }
  function themeOptions() {
    const dark = document.documentElement.dataset.theme === 'dark';
    return { dark, background: dark ? '#131722' : '#ffffff', text: dark ? '#d1d4dc' : '#131722', grid: dark ? '#1e222d' : '#f0f3fa', border: dark ? '#2a2e39' : '#e0e3eb', up: dark ? '#26a69a' : '#089981', down: dark ? '#ef5350' : '#f23645' };
  }
  function makeChartOptions(container, height) {
    const t = themeOptions();
    return { width: container.clientWidth || 600, height, autoSize: false, layout: { background: { type: 'solid', color: t.background }, textColor: t.text, fontFamily: 'Inter, Arial, sans-serif', fontSize: 11, attributionLogo: true },
      grid: { vertLines: { color: t.grid }, horzLines: { color: t.grid } },
      rightPriceScale: { borderColor: t.border, scaleMargins: { top: .08, bottom: .16 }, minimumWidth: 68 },
      // Leave enough right-side forecast space to sketch zones ahead of the
      // live candle without first having to pan the chart away from real time.
      timeScale: { borderColor: t.border, timeVisible: true, secondsVisible: false, rightOffset: 35, barSpacing: 8, minBarSpacing: 1, tickMarkFormatter: t => istTime(t) },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal, vertLine: { color: t.dark ? '#787b86' : '#9598a1', width: 1, style: LightweightCharts.LineStyle.Dashed, labelBackgroundColor: t.dark ? '#363a45' : '#434651' },
        horzLine: { color: t.dark ? '#787b86' : '#9598a1', width: 1, style: LightweightCharts.LineStyle.Dashed, labelBackgroundColor: t.dark ? '#363a45' : '#434651' } },
      localization: { locale: 'en-IN', timeFormatter: t => istTime(t) },
      // Keep touch movement direct on phones: one-finger drags can move either
      // chart axis, and disabling the coast avoids the delayed, slippery stop.
      kineticScroll: { touch: false },
      handleScale: { axisPressedMouseMove: { time: true, price: true }, mouseWheel: true, pinch: true },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true } };
  }
  function seriesType(type) {
    if (type === 'Bars') return LightweightCharts.BarSeries;
    if (['Line', 'Area', 'Baseline'].includes(type)) return LightweightCharts[type + 'Series'];
    return LightweightCharts.CandlestickSeries;
  }
  function styleForType(type) {
    const t = themeOptions();
    if (type === 'Line' || type === 'Area' || type === 'Baseline') return { color: t.up, lineWidth: 2, topColor: 'rgba(8,153,129,.24)', bottomColor: 'rgba(8,153,129,0)', baseValue: { type: 'price', price: state.normalized[0]?.close || 0 }, topLineColor: t.up, bottomLineColor: t.down };
    if (type === 'Bars') return { upColor: t.up, downColor: t.down, openVisible: true, thinBars: false };
    if (type === 'Hollow candles') return { upColor: t.background, downColor: t.down, borderUpColor: t.up, borderDownColor: t.down, wickUpColor: t.up, wickDownColor: t.down, wickVisible: true, borderVisible: true };
    return { upColor: t.up, downColor: t.down, borderUpColor: t.up, borderDownColor: t.down, wickUpColor: t.up, wickDownColor: t.down, wickVisible: true, borderVisible: true };
  }
  function heikinAshi(rows) {
    let prevOpen = null, prevClose = null;
    return rows.map(b => {
      const close = (b.open + b.high + b.low + b.close) / 4, open = prevOpen == null ? (b.open + b.close) / 2 : (prevOpen + prevClose) / 2;
      prevOpen = open; prevClose = close;
      return { ...b, open, close, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close) };
    });
  }
  function rowsFor(data) {
    const rows = (data?.charts?.[state.tf] || []).filter(b => Number.isFinite(Date.parse(b.time))).map(b => ({ ...b, time: timeFrom(b.time) })).filter(b => Number.isFinite(b.time));
    const last = rows[rows.length - 1], bid = Number(data?.feed?.bid);
    if (last?.forming && Number.isFinite(bid)) { last.close = bid; last.high = Math.max(last.high, bid); last.low = Math.min(last.low, bid); }
    return rows;
  }
  function detectStructure(tf) {
    const source = window.tvData?.charts?.[tf] || [], last = source.at(-1)?.time, cached = state.structureCache[tf];
    if (cached?.last === last) return cached.zones;
    const rows = source.filter(b => !b.forming && Number.isFinite(Date.parse(b.time)));
    if (rows.length < 20) return [];
    const mins = TF_MIN[tf], span = mins * 60000;
    const tr = rows.map((b, i) => i ? Math.max(b.high-b.low, Math.abs(b.high-rows[i-1].close), Math.abs(b.low-rows[i-1].close)) : b.high-b.low);
    const atr = tr.map((_, i) => i >= 13 ? tr.slice(i-13, i+1).reduce((a,b)=>a+b,0)/14 : NaN);
    const zones = [], active = [];
    const add = (kind, side, low, high, i) => { const z={kind,side,low,high,createdAt:Date.parse(rows[i].time)+span,endAt:null,createdIndex:i,expiryIndex:i+300,touches:0,maxFill:0,lastTouchIndex:-2,state:'active'}; zones.push(z); active.push(z); };
    for (let i=0;i<rows.length;i++) {
      const b=rows[i], a=atr[i], closeAt=Date.parse(b.time)+span;
      if (!Number.isFinite(a)||a<=0) continue;
      for (let k=active.length-1;k>=0;k--) {
        const z=active[k]; if(i<=z.createdIndex)continue;
        if(i>z.expiryIndex){z.endAt=Date.parse(rows[z.expiryIndex]?.time||b.time)+span;z.state='expired';active.splice(k,1);continue;}
        const overlap=b.high>=z.low&&b.low<=z.high; if(overlap&&i-z.lastTouchIndex>1){z.touches++;z.lastTouchIndex=i;}
        if(z.kind==='FVG'){
          const width=Math.max(z.high-z.low,1e-9), fill=z.side==='bullish'?Math.max(0,Math.min(1,(z.high-b.low)/width)):Math.max(0,Math.min(1,(b.high-z.low)/width));
          z.maxFill=Math.max(z.maxFill,fill); if(z.maxFill>=1){z.endAt=closeAt;z.state='filled';active.splice(k,1);}
        } else if(z.side==='bullish'?b.close<z.low:b.close>z.high){z.endAt=closeAt;z.state='invalidated';active.splice(k,1);}
      }
      if(i>=2){const bull=b.low-rows[i-2].high,bear=rows[i-2].low-b.high;if(bull>=.08*a)add('FVG','bullish',rows[i-2].high,b.low,i);if(bear>=.08*a)add('FVG','bearish',b.high,rows[i-2].low,i);}
      if(i>=11){
        const body=Math.abs(b.close-b.open), range=b.high-b.low, prev=rows.slice(i-10,i), prevHigh=Math.max(...prev.map(x=>x.high)), prevLow=Math.min(...prev.map(x=>x.low));
        const side=b.close>b.open&&b.close>prevHigh?'bullish':b.close<b.open&&b.close<prevLow?'bearish':'';
        if(side&&body>=.8*a&&range>=1.2*a){const opposite=rows.slice(Math.max(0,i-3),i).filter(x=>side==='bullish'?x.close<x.open:x.close>x.open);if(opposite.length){const origin=opposite[opposite.length-1];add('OB',side,origin.low,origin.high,i);}}
      }
    }
    zones.forEach(z=>{if(!z.endAt)z.endAt=Date.parse(rows[rows.length-1].time)+span;});
    state.structureCache[tf]={last,zones}; return zones;
  }
  function structureZonesForScale() {
    return cachedImportantChartZones();
  }
  // A saved zone is drawn when it is not hidden and its overlay is on:
  // group "important" -> Important zones, otherwise -> My zones.
  function zoneShown(z) {
    return !!z&&!z.hidden&&(!z.tf||z.tf===state.tf)&&(z.group==='important'?state.showImportantZones:state.showManualZones);
  }
  function chartZoneGroups() {
    const payload=window.tvFinderPayload||{},edits=window.tvZoneEdits||{zones:[],removed:[]},removed=edits.removed||[];
    const share=(a,b)=>Math.max(0,Math.min(Number(a.high),Number(b.high))-Math.max(Number(a.low),Number(b.low)))/Math.max(Number(a.high)-Number(a.low),Number(b.high)-Number(b.low),1e-9);
    const sources=[],counted=Object.fromEntries((payload.manual||[]).map(z=>[z.id,z]));
    (edits.zones||[]).filter(zoneShown).forEach(z=>sources.push({...z,...(counted[z.id]?{touches:counted[z.id].touches,first_touch:counted[z.id].first_touch}:{}),first_touch:z.start_time||counted[z.id]?.first_touch,kind:'manual',tf:'yours'}));
    // The old automatic structure zones are not drawn: every automatic zone now comes from the swing-zone finder
    // (tools/swing_zones.py via /api/v1/zones/algo, see algoChartZones) - the user, 6 Dec: "zones only from the code".
    const rank={D1:0,H4:1,H1:2,M15:3,M5:4,yours:-1},groups=[];
    const related=(a,b)=>{const overlap=Math.min(a.high,b.high)-Math.max(a.low,b.low),narrow=Math.max(.25,Math.min(a.high-a.low,b.high-b.low)),gap=Math.max(0,Math.max(a.low,b.low)-Math.min(a.high,b.high));return overlap/narrow>=.35||gap<=Math.max(.35,narrow*.12);};
    const refresh=g=>{
      const manual=g.members.find(z=>z.kind==='manual'),tfs=[...new Set(g.members.map(z=>z.tf).filter(tf=>tf&&tf!=='yours'))].sort((a,b)=>rank[a]-rank[b]),lead=tfs[0],primary=g.members.find(z=>z.tf===lead)||manual||g.members[0];
      if(manual){g.low=Number(manual.low);g.high=Number(manual.high);}else{const lo=Math.max(...g.members.map(z=>Number(z.low))),hi=Math.min(...g.members.map(z=>Number(z.high)));if(lo<=hi){g.low=lo;g.high=hi;}else{g.low=Number(primary.low);g.high=Number(primary.high);}}
      g.tf=manual?'yours':(lead||'');g.also=manual?tfs:tfs.slice(1);g.timeframes=tfs;g.kind=manual?'manual':'combined';
      g.manualId=manual?.id||null;g.group=manual?.group||null;g.start_time=manual?.start_time||null;g.end_time=manual?.end_time||null;g.color=manual?.color||'#e0b83f';g.opacity=manual?.opacity??.16;
      g.role=Number(payload.price)>=g.low&&Number(payload.price)<=g.high?'inside':Number(payload.price)>g.high?'support':'resistance';
      g.touches=Number(primary.touches||0);g.score=Math.max(...g.members.map(z=>Number(z.score||0)));g.reactions=Math.max(...g.members.map(z=>Number(z.reactions||0)));
      g.first_touch=manual?.start_time||g.members.map(z=>z.first_touch||z.start_time).filter(Boolean).sort((a,b)=>Date.parse(a)-Date.parse(b))[0]||null;
    };
    for(const source of sources){const hits=groups.filter(g=>related(g,source));if(!hits.length){const g={...source,members:[source],also:[],timeframes:[]};refresh(g);groups.push(g);continue;}const target=hits[0];for(const other of hits.slice(1)){target.members.push(...other.members);groups.splice(groups.indexOf(other),1);}target.members.push(source);refresh(target);}
    return groups;
  }
  function importantChartZones(groups) {
    const price=Number(window.tvData?.feed?.bid??window.tvFinderPayload?.price??state.raw.at(-1)?.close);if(!Number.isFinite(price))return [...groups.filter(z=>z.kind==='manual'),...algoChartZones()];
    const windowSize=(Number(window.tvData?.feed?.bid)>=10000?300:60),nearLimit=windowSize*2,farLimit=500;
    const tfRank={D1:5,H4:4,H1:3,M15:2,M5:1},rank=z=>{
      const distance=price<z.low?z.low-price:price>z.high?price-z.high:0;
      const tf=z.timeframes.reduce((n,tf)=>Math.max(n,tfRank[tf]||0),0),confluence=z.timeframes.length;
      return (confluence>1?90+confluence*12:0)+tf*14+Math.min(12,Number(z.score||0))*5+Math.min(5,Number(z.reactions||0))*4+Math.min(8,Number(z.touches||0))*2+(z.kind==='manual'?38:0)-distance/windowSize*18;
    };
    const distance=z=>price<z.low?z.low-price:price>z.high?price-z.high:0;
    const take=(items,count)=>items.sort((a,b)=>rank(b)-rank(a)).slice(0,count);
    const near=groups.filter(z=>distance(z)<=nearLimit),inside=take(near.filter(z=>z.low<=price&&price<=z.high),1);
    const below=take(near.filter(z=>z.high<price),2),above=take(near.filter(z=>z.low>price),2),selected=[...inside,...below,...above];
    for(const direction of ['below','above']){
      const far=groups.filter(z=>direction==='below'?z.high<price:z.low>price).filter(z=>distance(z)>nearLimit&&distance(z)<=farLimit)
        .filter(z=>z.timeframes.length>=2||((z.timeframes.includes('D1')||z.timeframes.includes('H4'))&&Number(z.score||0)>=1.5))
        .sort((a,b)=>distance(a)-distance(b)||rank(b)-rank(a))[0];
      if(far&&!selected.includes(far))selected.push(far);
    }
    // User-drawn zones are explicit chart annotations. Always include them;
    // the shortlist applies only to the automatically detected structure zones.
    const manual=groups.filter(z=>z.kind==='manual');
    return [...manual,...selected.filter(z=>z.kind!=='manual'),...algoChartZones()];
  }
  // Zones from the finder for the timeframe on screen, drawn as boxes with their own start and end times.
  function algoChartZones() {
    const algo=window.tvAlgoZones;if(!state.showZones||!algo?.zones)return [];
    return algo.zones.map(z=>({low:Number(z.low),high:Number(z.high),start_time:z.start,end_time:z.end,first_touch:z.start,
      kind:'manual',group:'algo',side:z.side,flip:!!z.flip,touches:z.touches,tf:algo.tf,timeframes:[],also:[],
      color:z.side==='resistance'?'#c62828':'#00897b',opacity:.2}));
  }
  function cachedImportantChartZones() {
    const payload=window.tvFinderPayload,edits=window.tvZoneEdits,algo=window.tvAlgoZones,price=Number(window.tvData?.feed?.bid??payload?.price),instrument=window.tvInstrument;
    const cached=state.zoneOverlayCache;
    const tf=state.tf,showAuto=state.showZones,showManual=state.showManualZones,showImportant=state.showImportantZones;
    if(cached?.payload===payload&&cached?.edits===edits&&cached?.algo===algo&&cached?.price===price&&cached?.instrument===instrument&&cached?.tf===tf&&cached?.showAuto===showAuto&&cached?.showManual===showManual&&cached?.showImportant===showImportant)return cached.zones;
    const zones=importantChartZones(chartZoneGroups());state.zoneOverlayCache={payload,edits,algo,price,instrument,tf,showAuto,showManual,showImportant,zones};return zones;
  }
  // Left and right edge of a saved zone in seconds, using the live drag values while an edge is dragged.
  function zoneSpan(z,drag) {
    const live=drag?.moved?drag:null;
    return {start:Number.isFinite(live?.nextStart)?live.nextStart:timeFrom(z.start_time||''),
            end:Number.isFinite(live?.nextEnd)?live.nextEnd:timeFrom(z.end_time||'')};
  }
  function manualZoneAt(clientX,clientY) {
    if(!state.chart||!state.candle||state.hidden)return null;
    const rect=$('#tv-main-chart').getBoundingClientRect(),x=clientX-rect.left,y=clientY-rect.top,right=rect.width-70;
    if(x<0||x>right||y<0||y>rect.height-28)return null;
    const hits=(window.tvZoneEdits?.zones||[]).filter(zoneShown).map(z=>({ ...z, manualId:z.id })).map(z=>{
      const a=state.candle.priceToCoordinate(z.high),b=state.candle.priceToCoordinate(z.low);
      if(a==null||b==null)return null;
      const top=Math.min(a,b),bottom=Math.max(a,b);
      if(y<top-5||y>bottom+5)return null;
      const span=zoneSpan(z),xs=Number.isFinite(span.start)?(drawingTimeCoordinate(span.start)??0):0;
      const xe=Number.isFinite(span.end)?(drawingTimeCoordinate(span.end)??right):right;
      if(x<xs-5||x>xe+5)return null;
      const edge=Math.min(7,Math.max(3,(bottom-top)/3));
      const part=Number.isFinite(span.end)&&Math.abs(x-xe)<=6?'right':Math.abs(x-xs)<=6&&xs>0?'left':Math.abs(y-top)<=edge?'top':Math.abs(y-bottom)<=edge?'bottom':'move';
      return {zone:z,part,distance:y<top?top-y:y>bottom?y-bottom:0};
    }).filter(Boolean).sort((a,b)=>a.distance-b.distance);
    return hits[0]||null;
  }
  function zoneEditPointerDown(ev) {
    if(ev.button!==0||state.tool!=='cursor'||state.zoneDrag)return;
    const hit=manualZoneAt(ev.clientX,ev.clientY);
    if(!hit){if(state.selectedZoneId){state.selectedZoneId=null;state.selectedZoneAnchor=null;drawOverlays();}return;}
    ev.preventDefault();ev.stopImmediatePropagation();
    state.selectedDrawing=null;state.selectedDrawingAnchor=null;state.selectedZoneId=hit.zone.manualId;
    state.selectedZoneAnchor={x:ev.clientX,y:ev.clientY};
    if(!hit.zone.locked){const span=zoneSpan(hit.zone);state.zoneDrag={id:hit.zone.manualId,part:hit.part,startX:ev.clientX,startY:ev.clientY,low:Number(hit.zone.low),high:Number(hit.zone.high),start:span.start,end:span.end,moved:false};$('#tv-main-chart').setPointerCapture?.(ev.pointerId);}
    paintObjectTree();drawOverlays();
  }
  function zoneEditPointerMove(ev) {
    const drag=state.zoneDrag,host=$('#tv-main-chart');
    if(!drag){const hit=state.tool==='cursor'&&manualZoneAt(ev.clientX,ev.clientY);host.style.cursor=hit?(hit.zone.locked?'default':hit.part==='move'?'move':hit.part==='left'||hit.part==='right'?'ew-resize':'ns-resize'):'';return;}
    if(drag.part==='left'||drag.part==='right'){
      // Horizontal edge drag: the zone ends (or starts) exactly where the user lets go.
      if(Math.abs(ev.clientX-drag.startX)>2)drag.moved=true;if(!drag.moved)return;
      const t=pointFromPointer(ev)?.time;if(!Number.isFinite(t))return;
      const minSpan=60*(TF_MIN[state.tf]||1);
      if(drag.part==='right')drag.nextEnd=Math.max(t,(Number.isFinite(drag.start)?drag.start:t)+minSpan);
      else drag.nextStart=Number.isFinite(drag.end)?Math.min(t,drag.end-minSpan):t;
      drawOverlays();return;
    }
    const dy=ev.clientY-drag.startY;if(Math.abs(dy)>2)drag.moved=true;if(!drag.moved)return;
    const rect=host.getBoundingClientRect(),p0=state.candle.coordinateToPrice(drag.startY-rect.top),p1=state.candle.coordinateToPrice(ev.clientY-rect.top);
    if(p0==null||p1==null)return;
    const shift=Number(p0)-Number(p1),round=n=>Math.round(n*100)/100;
    if(drag.part==='move'){drag.nextLow=round(drag.low+shift);drag.nextHigh=round(drag.high+shift);}
    else if(drag.part==='top'){drag.nextLow=drag.low;drag.nextHigh=round(Math.max(drag.high+shift,drag.low+.1));}
    else{drag.nextLow=round(Math.min(drag.low+shift,drag.high-.1));drag.nextHigh=drag.high;}
    drawOverlays();
  }
  function zoneEditPointerUp(ev) {
    const drag=state.zoneDrag;if(!drag)return;
    state.zoneDrag=null;$('#tv-main-chart').style.cursor='';
    const iso=s=>new Date(s*1000).toISOString();
    if(drag.moved&&Number.isFinite(drag.nextEnd))window.tvSaveZoneEdit?.({op:'update',id:drag.id,end_time:iso(drag.nextEnd)});
    else if(drag.moved&&Number.isFinite(drag.nextStart))window.tvSaveZoneEdit?.({op:'update',id:drag.id,start_time:iso(drag.nextStart)});
    else if(drag.moved&&Number.isFinite(drag.nextLow)&&Number.isFinite(drag.nextHigh))window.tvSaveZoneEdit?.({op:'update',id:drag.id,low:drag.nextLow,high:drag.nextHigh});
    else drawOverlays();
  }
  function zoneEditDoubleClick(ev) {
    if(state.tool!=='cursor')return;
    const hit=manualZoneAt(ev.clientX,ev.clientY);if(!hit)return;
    ev.preventDefault();ev.stopImmediatePropagation();
    if(window.confirm(`Delete your zone ${Number(hit.zone.low).toFixed(2)}–${Number(hit.zone.high).toFixed(2)}?`))window.tvSaveZoneEdit?.({op:'delete',id:hit.zone.manualId});
  }
  function firstBarAtOrAfter(rows,time) {
    let low=0,high=rows.length;
    while(low<high){const mid=(low+high)>>1;if(rows[mid].time<time)low=mid+1;else high=mid;}
    return low<rows.length?low:-1;
  }
  function rankedObFvgZones() {
    const charts=window.tvData?.charts||{},m15=charts.M15,m5=charts.M5;
    const latest=Number(state.raw.at(-1)?.time||0)*1000,currentPrice=Number(window.tvData?.feed?.bid),cached=state.obFvgOverlayCache;
    if(cached?.m15===m15&&cached?.m5===m5&&cached?.latest===latest&&cached?.price===currentPrice)return cached.zones;
    const all=[];
    for(const [tf,source] of [['M15',m15],['M5',m5]]){
      if(!source)continue;
      all.push(...detectStructure(tf).map(z=>({...z,tf})));
    }
    const zones=all.filter(z=>z.state==='active'&&z.maxFill<.82&&z.createdAt<=latest)
      .map(z=>({...z,_score:(z.tf==='M15'?4:0)+(z.kind==='OB'?2:0)+Math.min(3,z.touches||0)*.55-Math.max(0,latest-z.createdAt)/(TF_MIN[z.tf]*60000)*.008-(Number.isFinite(currentPrice)?Math.abs((z.low+z.high)/2-currentPrice)/Math.max(.1,Math.abs(currentPrice)*.0005):0)}))
      .sort((a,b)=>b._score-a._score||b.createdAt-a.createdAt);
    state.obFvgOverlayCache={m15,m5,latest,price:currentPrice,zones};
    return zones;
  }
  function autoscaleWithStructure(base) {
    // Market structure boxes are visual overlays and must not pull the candle scale
    // away from the active price action (as happens with distant daily zones).
    return base();
  }
  function showOhlc(bar) {
    const el = $('#tv-ohlc'); if (!el || !bar) return;
    const up = bar.close >= bar.open, change = bar.close - bar.open, pct = bar.open ? change / bar.open * 100 : 0;
    el.innerHTML = `O <b>${priceFmt(bar.open)}</b> H <b>${priceFmt(bar.high)}</b> L <b>${priceFmt(bar.low)}</b> C <b class="${up ? 'tv-up' : 'tv-down'}">${priceFmt(bar.close)} ${change >= 0 ? '+' : ''}${priceFmt(change)} (${pct.toFixed(2)}%)</b>`;
  }
  function showLineValue(point) { const el = $('#tv-ohlc'); if (el && Number.isFinite(point?.value)) el.innerHTML = `C <b>${priceFmt(point.value)}</b>`; }
  function makePane(name, height = 124) {
    const host = $('#tv-indicator-panes');
    const wrap = document.createElement('section'); wrap.className = 'tv-pane-wrap'; wrap.dataset.study = name;
    wrap.innerHTML = `<header><span>${esc(name)}</span><button type="button" aria-label="Remove ${esc(name)}">×</button></header><div class="tv-pane-chart"></div>`;
    host.appendChild(wrap);
    wrap.querySelector('button').addEventListener('click', () => removeStudy(name));
    const el = wrap.querySelector('.tv-pane-chart'), chart = LightweightCharts.createChart(el, makeChartOptions(el, height));
    chart.applyOptions({ timeScale: { visible: false }, rightPriceScale: { scaleMargins: { top: .08, bottom: .08 }, minimumWidth: 68 } });
    const sync = (source, target) => { const r = source.getVisibleLogicalRange(), q = target.getVisibleLogicalRange(); if (r && (!q || Math.abs(r.from-q.from)>.01 || Math.abs(r.to-q.to)>.01)) target.setVisibleLogicalRange(r); };
    state.chart.timeScale().subscribeVisibleLogicalRangeChange(() => sync(state.chart.timeScale(), chart.timeScale()));
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => sync(chart.timeScale(), state.chart.timeScale()));
    state.panes.push({ name, wrap, chart, series: [] });
    return state.panes[state.panes.length - 1];
  }
  function addLine(chart, color, title, width = 2) {
    const series = chart.addSeries(LightweightCharts.LineSeries, { color, lineWidth: width, title, lastValueVisible: false, priceLineVisible: false });
    return series;
  }

  function sma(rows, length, key = 'close') {
    const out = []; let total = 0;
    rows.forEach((r, i) => { total += Number(r[key] || 0); if (i >= length) total -= Number(rows[i - length][key] || 0); if (i >= length - 1) out.push({ time: r.time, value: total / length }); });
    return out;
  }
  function ema(rows, length) {
    const out = [], k = 2 / (length + 1); let prev = null;
    rows.forEach((r, i) => { prev = prev == null ? r.close : r.close * k + prev * (1 - k); if (i >= length - 1) out.push({ time: r.time, value: prev }); });
    return out;
  }
  function rsi(rows, length = 14) {
    const out = []; let ag = 0, al = 0;
    for (let i = 1; i < rows.length; i++) {
      const d = rows[i].close - rows[i - 1].close, g = Math.max(0, d), l = Math.max(0, -d);
      if (i <= length) { ag += g / length; al += l / length; }
      else { ag = (ag * (length - 1) + g) / length; al = (al * (length - 1) + l) / length; }
      if (i >= length) out.push({ time: rows[i].time, value: al === 0 ? 100 : 100 - 100 / (1 + ag / al) });
    }
    return out;
  }
  function atr(rows, length = 14) {
    const tr = rows.map((r, i) => Math.max(r.high - r.low, i ? Math.abs(r.high - rows[i - 1].close) : 0, i ? Math.abs(r.low - rows[i - 1].close) : 0));
    const out = []; let v = 0;
    tr.forEach((x, i) => { if (i < length) v += x / length; else v = (v * (length - 1) + x) / length; if (i >= length - 1) out.push({ time: rows[i].time, value: v }); });
    return out;
  }
  function macd(rows) {
    const f = new Map(ema(rows, 12).map(x => [x.time, x.value])), s = new Map(ema(rows, 26).map(x => [x.time, x.value]));
    const line = rows.filter(x => f.has(x.time) && s.has(x.time)).map(x => ({ time: x.time, value: f.get(x.time) - s.get(x.time) }));
    const signal = ema(line.map(x => ({ ...x, open: x.value, high: x.value, low: x.value, close: x.value })), 9);
    const sm = new Map(signal.map(x => [x.time, x.value]));
    return { line, signal, hist: line.filter(x => sm.has(x.time)).map(x => ({ time: x.time, value: x.value - sm.get(x.time), color: x.value >= sm.get(x.time) ? '#26a69a' : '#ef5350' })) };
  }
  function bollinger(rows, length = 20, mult = 2) {
    const mid = sma(rows, length), byTime = new Map(mid.map(x => [x.time, x.value])), upper = [], lower = [];
    rows.forEach((r, i) => { if (i < length - 1) return; const mean = byTime.get(r.time), v = rows.slice(i - length + 1, i + 1).reduce((s, x) => s + (x.close - mean) ** 2, 0) / length, dev = Math.sqrt(v) * mult; upper.push({ time: r.time, value: mean + dev }); lower.push({ time: r.time, value: mean - dev }); });
    return { mid, upper, lower };
  }
  function vwap(rows) {
    const out = []; let pv = 0, volume = 0, day = '';
    rows.forEach(r => { const key = new Date(r.time * 1000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); if (key !== day) { day = key; pv = 0; volume = 0; }
      const v = Math.max(1, Number(r.volume || 0)), p = (r.high + r.low + r.close) / 3; pv += p * v; volume += v; out.push({ time: r.time, value: pv / volume }); });
    return out;
  }
  function stochastic(rows, length = 14, smooth = 3) {
    const k = [], d = [];
    rows.forEach((r, i) => { if (i < length - 1) return; const w = rows.slice(i - length + 1, i + 1), lo = Math.min(...w.map(x => x.low)), hi = Math.max(...w.map(x => x.high)); k.push({ time: r.time, value: hi === lo ? 50 : (r.close - lo) / (hi - lo) * 100 }); });
    const fake = k.map(x => ({ ...x, open: x.value, high: x.value, low: x.value, close: x.value }));
    const dm = new Map(sma(fake, smooth).map(x => [x.time, x.value])); k.forEach(x => { if (dm.has(x.time)) d.push({ time: x.time, value: dm.get(x.time) }); });
    return { k, d };
  }
  function rollingBands(rows,length,mode='donchian',mult=2){
    const upper=[],middle=[],lower=[],emaAt=mode==='donchian'?null:new Map(ema(rows,length).map(x=>[x.time,x.value])),atrAt=mode==='donchian'?null:new Map(atr(rows,length).map(x=>[x.time,x.value]));
    rows.forEach((r,i)=>{if(i<length-1)return;const win=rows.slice(i-length+1,i+1);let mid,top,bot;
      if(mode==='donchian'){top=Math.max(...win.map(x=>x.high));bot=Math.min(...win.map(x=>x.low));mid=(top+bot)/2;}
      else{mid=emaAt.get(r.time);if(!Number.isFinite(mid))return;const vol=atrAt.get(r.time)||0;top=mid+mult*vol;bot=mid-mult*vol;}
      upper.push({time:r.time,value:top});middle.push({time:r.time,value:mid});lower.push({time:r.time,value:bot});
    });return{upper,middle,lower};
  }
  function oscillator(rows,name,length=14){
    if(name==='Williams %R'||name==='CCI'){
      const out=[];rows.forEach((r,i)=>{if(i<length-1)return;const win=rows.slice(i-length+1,i+1),tp=win.map(x=>(x.high+x.low+x.close)/3),mean=tp.reduce((a,b)=>a+b,0)/length;
        if(name==='Williams %R'){const hi=Math.max(...win.map(x=>x.high)),lo=Math.min(...win.map(x=>x.low));out.push({time:r.time,value:hi===lo?-50:(hi-r.close)/(hi-lo)*-100});}
        else{const dev=tp.reduce((a,v)=>a+Math.abs(v-mean),0)/length;out.push({time:r.time,value:dev===0?0:(tp.at(-1)-mean)/(.015*dev)});}});return out;
    }
    if(name==='Rate of Change'||name==='Momentum')return rows.flatMap((r,i)=>i<length?[]:[{time:r.time,value:name==='Momentum'?r.close-rows[i-length].close:(r.close/rows[i-length].close-1)*100}]);
    if(name==='On-Balance Volume'){let total=0;return rows.map((r,i)=>{if(i)total+=(r.close>rows[i-1].close?1:r.close<rows[i-1].close?-1:0)*Number(r.volume||0);return{time:r.time,value:total};});}
    if(name==='ADX'){
      const tr=[],plus=[],minus=[];rows.forEach((r,i)=>{if(!i){tr.push(r.high-r.low);plus.push(0);minus.push(0);return;}const p=r.high-rows[i-1].high,m=rows[i-1].low-r.low;tr.push(Math.max(r.high-r.low,Math.abs(r.high-rows[i-1].close),Math.abs(r.low-rows[i-1].close)));plus.push(p>m&&p>0?p:0);minus.push(m>p&&m>0?m:0);});
      const smooth=x=>{let s=0;return x.map((v,i)=>{s=i<length?s+v:s-s/length+v;return s;});},st=smooth(tr),sp=smooth(plus),sm=smooth(minus),dx=[];rows.forEach((r,i)=>{if(i<length-1||!st[i])return;const p=100*sp[i]/st[i],m=100*sm[i]/st[i],d=p+m?100*Math.abs(p-m)/(p+m):0;dx.push({time:r.time,value:d,plus:p,minus:m});});
      let adx=0;return dx.map((x,i)=>{adx=i<length?((adx*i+x.value)/(i+1)):(adx*(length-1)+x.value)/length;return{...x,value:adx};});
    }
    return [];
  }

  function clearStudies() {
    for (const p of state.panes) p.chart.remove();
    state.panes = []; $('#tv-indicator-panes').replaceChildren();
    if (state.chart) for (const x of state.studies) for (const s of x.series || []) { try { state.chart.removeSeries(s); } catch (_) {} }
    state.studies.forEach(x => { if (x.name === 'Volume' && x.series?.[0]) { try { state.chart.removeSeries(x.series[0]); } catch (_) {} } });
    state.studies = [];
  }
  function updateStudySeries(series, points, incremental, previousTime) {
    if(!incremental){series.setData(points);return;}
    if(!points.length)return;
    const last=points.at(-1),previous=points.at(-2);
    if(previousTime!=null&&last.time<previousTime){series.setData(points);return;}
    if(previousTime!=null&&last.time>previousTime&&previous?.time===previousTime)series.update(previous);
    series.update(last);
  }
  function drawStudies(incremental=false, previousTime=null) {
    if (!state.chart || !state.raw.length) return;
    const signature = state.studies.map(x => `${x.name}:${x.length}:${x.mult}:${x.color}`).join('|');
    if (state.studySignature === signature && state.studies.every(x => x.series?.length)) {
      const rows = state.raw;
      state.studies.forEach(study => {
        const series = study.series, name = study.name;
        if (name === 'Volume') updateStudySeries(series[0],rows.map(r => ({ time: r.time, value: Number(r.volume || 0), color: r.close >= r.open ? 'rgba(8,153,129,.52)' : 'rgba(242,54,69,.52)' })),incremental,previousTime);
        else if (name === 'Moving Average') updateStudySeries(series[0],sma(rows, study.length || 20),incremental,previousTime);
        else if (name === 'Exponential Moving Average') updateStudySeries(series[0],ema(rows, study.length || 20),incremental,previousTime);
        else if (name === 'Bollinger Bands') { const bb=bollinger(rows,study.length||20,study.mult||2); series.forEach((s,i)=>updateStudySeries(s,[bb.upper,bb.mid,bb.lower][i],incremental,previousTime)); }
        else if (name === 'VWAP') updateStudySeries(series[0],vwap(rows),incremental,previousTime);
        else if (name === 'Donchian Channels'||name==='Keltner Channels') {const d=rollingBands(rows,study.length||20,name==='Donchian Channels'?'donchian':'keltner',study.mult||2);series.forEach((s,i)=>updateStudySeries(s,[d.upper,d.middle,d.lower][i],incremental,previousTime));}
        else if (name === 'RSI') updateStudySeries(series[0],rsi(rows,study.length||14),incremental,previousTime);
        else if (name === 'ATR') updateStudySeries(series[0],atr(rows,study.length||14),incremental,previousTime);
        else if (name === 'Stochastic') { const d=stochastic(rows,study.length||14,study.smooth||3); updateStudySeries(series[0],d.k,incremental,previousTime); updateStudySeries(series[1],d.d,incremental,previousTime); }
        else if (name === 'MACD') { const d=macd(rows); updateStudySeries(series[0],d.hist,incremental,previousTime); updateStudySeries(series[1],d.line,incremental,previousTime); updateStudySeries(series[2],d.signal,incremental,previousTime); }
        else if (['CCI','Williams %R','Rate of Change','Momentum','On-Balance Volume'].includes(name)) updateStudySeries(series[0],oscillator(rows,name,study.length||14),incremental,previousTime);
        else if (name === 'ADX') {const d=oscillator(rows,name,study.length||14);updateStudySeries(series[0],d.map(x=>({time:x.time,value:x.value})),incremental,previousTime);updateStudySeries(series[1],d.map(x=>({time:x.time,value:x.plus})),incremental,previousTime);updateStudySeries(series[2],d.map(x=>({time:x.time,value:x.minus})),incremental,previousTime);}
      });
      return;
    }
    for (const x of state.studies) for (const s of x.series || []) { try { state.chart.removeSeries(s); } catch (_) {} }
    for (const p of state.panes) p.chart.remove(); state.panes = []; $('#tv-indicator-panes').replaceChildren();
    for (const x of state.studies) x.series = [];
    for (const study of state.studies) {
      const rows = state.raw, name = study.name;
      if (name === 'Volume') {
        const series = state.chart.addSeries(LightweightCharts.HistogramSeries, { priceScaleId: 'volume', priceFormat: { type: 'volume' }, base: 0, lastValueVisible: false, priceLineVisible: false });
        series.setData(rows.map(r => ({ time: r.time, value: Number(r.volume || 0), color: r.close >= r.open ? 'rgba(8,153,129,.52)' : 'rgba(242,54,69,.52)' })));
        state.chart.priceScale('volume').applyOptions({ scaleMargins: { top: .82, bottom: 0 }, visible: false }); study.series = [series]; continue;
      }
      if (name === 'Moving Average' || name === 'Exponential Moving Average') {
        const series = addLine(state.chart, study.color, `${name} ${study.length || 20}`); series.setData(name === 'Moving Average' ? sma(rows, study.length || 20) : ema(rows, study.length || 20)); study.series = [series]; continue;
      }
      if (name === 'Bollinger Bands') {
        const bb = bollinger(rows, study.length || 20, study.mult || 2);
        ['upper', 'mid', 'lower'].forEach((k, i) => { const s = addLine(state.chart, [study.color, '#6b7280', study.color][i], i === 1 ? 'BB basis' : `BB ${i ? 'lower' : 'upper'}`, 1); s.setData(bb[k]); study.series.push(s); }); continue;
      }
      if (name === 'VWAP') { const s = addLine(state.chart, study.color, 'VWAP'); s.setData(vwap(rows)); study.series = [s]; continue; }
      if(name==='Donchian Channels'||name==='Keltner Channels'){const d=rollingBands(rows,study.length||20,name==='Donchian Channels'?'donchian':'keltner',study.mult||2);study.series=[d.upper,d.middle,d.lower].map((v,i)=>{const s=addLine(state.chart,i===1?'#8a8d98':study.color,`${name} ${['upper','basis','lower'][i]}`,1);s.setData(v);return s;});continue;}
      const pane = makePane(name, name === 'MACD' ? 142 : 112);
      if (name === 'RSI') { const s = addLine(pane.chart, study.color, `RSI ${study.length||14}`); s.setData(rsi(rows,study.length||14)); s.createPriceLine({ price: 70, color: '#8a8d98', lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, title: '70' }); s.createPriceLine({ price: 30, color: '#8a8d98', lineStyle: LightweightCharts.LineStyle.Dashed, axisLabelVisible: false, title: '30' }); pane.series.push(s); }
      else if (name === 'ATR') { const s = addLine(pane.chart, study.color, `ATR ${study.length||14}`); s.setData(atr(rows,study.length||14)); pane.series.push(s); }
      else if (name === 'Stochastic') { const d = stochastic(rows,study.length||14,study.smooth||3); [d.k, d.d].forEach((v, i) => { const s = addLine(pane.chart, i ? '#ff6d00' : study.color, i ? '%D' : '%K'); s.setData(v); pane.series.push(s); }); }
      else if (name === 'MACD') { const d = macd(rows), h = pane.chart.addSeries(LightweightCharts.HistogramSeries, { priceFormat: { type: 'price', precision: 3, minMove: .001 } }); h.setData(d.hist); const m = addLine(pane.chart, study.color, 'MACD'); m.setData(d.line); const s = addLine(pane.chart, '#ff6d00', 'Signal'); s.setData(d.signal); pane.series.push(h, m, s); }
      else if(['CCI','Williams %R','Rate of Change','Momentum','On-Balance Volume'].includes(name)){const s=addLine(pane.chart,study.color,`${name} ${study.length||14}`);s.setData(oscillator(rows,name,study.length||14));if(['CCI','Williams %R','Rate of Change','Momentum'].includes(name))s.createPriceLine({price:0,color:'#8a8d98',lineStyle:LightweightCharts.LineStyle.Dashed,axisLabelVisible:false,title:'0'});if(name==='CCI')[-100,100].forEach(price=>s.createPriceLine({price,color:'#8a8d98',lineStyle:LightweightCharts.LineStyle.Dashed,axisLabelVisible:false,title:String(price)}));if(name==='Williams %R')[-80,-20].forEach(price=>s.createPriceLine({price,color:'#8a8d98',lineStyle:LightweightCharts.LineStyle.Dashed,axisLabelVisible:false,title:String(price)}));pane.series.push(s);}
      else if(name==='ADX'){const d=oscillator(rows,name,study.length||14);['ADX','+DI','-DI'].forEach((title,i)=>{const s=addLine(pane.chart,[study.color,'#089981','#f23645'][i],title,1);s.setData(d.map(x=>({time:x.time,value:[x.value,x.plus,x.minus][i]})));pane.series.push(s);});pane.series[0].createPriceLine({price:25,color:'#8a8d98',lineStyle:LightweightCharts.LineStyle.Dashed,axisLabelVisible:false,title:'25'});}
      study.series = pane.series;
    }
    state.studySignature = signature;
    paintStudyLegend();
  }

  function renderMain(data, resetWindow = false) {
    if (!state.chart) return;
    const previousRaw=state.raw,previousLast=previousRaw.at(-1),source = rowsFor(data); if (!source.length) return;
    const previousTime=previousLast?.time,previousLength=previousRaw.length;
    const samePrefix=previousLength>0&&source.length>=previousLength&&previousRaw.slice(0,-1).every((b,i)=>{
      const n=source[i];return n&&b.time===n.time&&b.open===n.open&&b.high===n.high&&b.low===n.low&&b.close===n.close&&b.volume===n.volume;
    });
    const sameLast=source.length===previousLength&&source.at(-1)?.time===previousTime;
    const appendedOne=source.length===previousLength+1&&source.at(-2)?.time===previousTime&&source.at(-1)?.time>previousTime;
    const timeframeChanged=state.dataKey!==state.tf,typeChanged=state.appliedType!==state.type;
    const incremental=!resetWindow&&!timeframeChanged&&!typeChanged&&samePrefix&&(sameLast||appendedOne);
    state.raw = source;
    state.normalized = state.type === 'Heikin Ashi' ? heikinAshi(source) : source;
    const oldRange = !resetWindow&&!incremental ? state.chart.timeScale().getVisibleLogicalRange() : null;
    if (!state.candle || state.appliedType !== state.type) {
      if (state.candle) state.chart.removeSeries(state.candle);
      state.candle = state.chart.addSeries(seriesType(state.type), styleForType(state.type)); state.appliedType = state.type;
      state.quoteLine = null;
    }
    let points = state.normalized;
    if (state.type === 'Line' || state.type === 'Area' || state.type === 'Baseline') points = points.map(b => ({ time: b.time, value: b.close }));
    state.candle.applyOptions({ autoscaleInfoProvider: autoscaleWithStructure });
    if(incremental){
      if(appendedOne)state.candle.update(points.at(-2));
      state.candle.update(points.at(-1));
    }else state.candle.setData(points);
    const last = source[source.length - 1]; state.lastUpdate = last.time;
    state.dataKey = state.tf;
    if(!incremental&&oldRange&&!resetWindow&&!timeframeChanged){
      try { state.chart.timeScale().setVisibleLogicalRange(oldRange); } catch (_) {}
    }else if(!incremental){
      const wanted = state.tf === 'M1' ? 240 : state.tf === 'M5' ? 180 : state.tf === 'M15' ? 160 : state.tf === 'M30' ? 140 : state.tf === 'H1' ? 120 : state.tf === 'H4' ? 100 : 120;
      state.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, points.length - wanted), to: points.length + 35 });
    }
    const bid = Number(data?.feed?.bid);
    if (Number.isFinite(bid)) {
      applyQuoteLine(bid);
      state.lastQuote=bid;
    }
    showOhlc(last); updateHeader(data, last); drawStudies(incremental,previousTime); drawTradeMarkers(data); drawOverlays();
  }

  function applyQuoteLine(price) {
    const options={price,color:'#2962ff',lineWidth:1,lineStyle:LightweightCharts.LineStyle.Dotted,axisLabelVisible:true,title:'BID'};
    if(state.quoteLine)state.quoteLine.applyOptions(options);
    else state.quoteLine=state.candle.createPriceLine(options);
  }

  function updateHeader(data, last) {
    const symbol = window.tvInstrument || 'CHART';
    $('#tv-symbol-name').textContent = symbol; $('#tv-series-title').textContent = symbol;
    const latest = data?.feed?.tick_time ? new Date(data.feed.tick_time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—';
    const live = $('#chart-live-time'); if (live) live.textContent = `${priceFmt(Number(data?.feed?.bid || last?.close))} · ${latest} IST`;
    const heading = $('#chart-heading'); if (heading) heading.textContent = `${TF_LABEL[state.tf]} · ${state.raw.length.toLocaleString()} bars`;
    const activeType = $('#tv-chart-type-button'); if (activeType) activeType.textContent = `${state.type} ▾`;
    $('#chart-window-status')?.replaceChildren(document.createTextNode('LIVE'));
    const trades=window.tvChartTrades||[],open=trades.filter(x=>String(x.status||'').toUpperCase()==='OPEN');
    const closed=trades.filter(x=>!['OPEN','PENDING','CANCELLED'].includes(String(x.status||'').toUpperCase()));
    const count = $('#chart-trade-count'); if (count) count.textContent = `Positions · ${open.length} open · ${closed.length} closed`;
    if(state.sidePanel==='watchlist')renderSidePanel();
    const tradeSignature=trades.map(x=>`${x.id||''}:${x.status||''}`).join('|');if(state.sidePanel==='trades'&&tradeSignature!==state.tradePanelSignature){state.tradePanelSignature=tradeSignature;renderSidePanel();}
  }
  function showSidePanel(name){state.sidePanel=state.sidePanel===name?null:name;$('#tv-object-tree').hidden=true;renderSidePanel();}
  function renderSidePanel(){
    const panel=$('#tv-side-panel');if(!panel)return;panel.hidden=!state.sidePanel;if(!state.sidePanel)return;
    const symbol=window.tvInstrument||'CHART', price=Number(window.tvData?.feed?.bid), names={watchlist:'Watchlist',alerts:'Alerts',trades:'Positions'};let body='';
    if(state.sidePanel==='watchlist')body=`<div class="tv-watchlist-quote"><strong>${esc(symbol)}</strong><b>${Number.isFinite(price)?priceFmt(price):'—'}</b><small>${esc(TF_LABEL[state.tf])}</small></div><div class="tv-watchlist-symbols">${(window.tvSymbols&&window.tvSymbols.length?window.tvSymbols:[symbol]).map(s=>`<button data-watch-symbol="${s}" class="${symbol===s?'active':''}">${s}<span>${symbol===s&&Number.isFinite(price)?priceFmt(price):'Open chart'}</span></button>`).join('')}</div>`;
    if(state.sidePanel==='alerts')body=`<form id="tv-alert-form"><label>Price <input name="price" type="number" step="0.01" required value="${Number.isFinite(price)?price.toFixed(2):''}"></label><label>Trigger <select name="condition"><option value="above">Crosses above</option><option value="below">Crosses below</option></select></label><button type="submit">Create alert</button></form><div class="tv-alert-list">${state.alerts.map((a,i)=>`<div class="tv-alert-row"><span>${a.triggered?'Triggered · ':''}${esc(a.condition)} ${priceFmt(a.price)}</span><button data-alert-delete="${i}" aria-label="Delete alert">×</button></div>`).join('')||'<p class="tv-object-empty">No price alerts for this symbol</p>'}</div>`;
    if(state.sidePanel==='trades')body=renderTradesPanel();
    panel.innerHTML=`<header>${names[state.sidePanel]}<button type="button" data-side-close aria-label="Close panel">×</button></header><div class="tv-side-content">${body}</div>`;
    panel.querySelector('[data-side-close]')?.addEventListener('click',()=>showSidePanel(state.sidePanel));
    panel.querySelectorAll('[data-watch-symbol]').forEach(b=>b.addEventListener('click',()=>{const select=$('#instrument-select');if(select){select.value=b.dataset.watchSymbol;select.dispatchEvent(new Event('change',{bubbles:true}));}showSidePanel(null);}));
    panel.querySelector('#tv-alert-form')?.addEventListener('submit',ev=>{ev.preventDefault();const fd=new FormData(ev.currentTarget),target=Number(fd.get('price'));if(!Number.isFinite(target))return;state.alerts.push({price:target,condition:fd.get('condition'),lastPrice:Number(window.tvData?.feed?.bid),triggered:false,createdAt:Date.now()});savePrefs();renderSidePanel();});
    panel.querySelectorAll('[data-alert-delete]').forEach(b=>b.addEventListener('click',()=>{state.alerts.splice(Number(b.dataset.alertDelete),1);savePrefs();renderSidePanel();}));
    panel.querySelectorAll('[data-trade-tab]').forEach(b=>b.addEventListener('click',()=>{state.tradeTab=b.dataset.tradeTab;renderSidePanel();}));
    panel.querySelector('#tv-trade-search')?.addEventListener('input',ev=>{state.tradeQuery=ev.target.value;const q=state.tradeQuery.toLowerCase();panel.querySelectorAll('[data-trade-row]').forEach(row=>{row.hidden=!row.dataset.tradeRow.includes(q);});});
    panel.querySelectorAll('[data-focus-trade]').forEach(b=>b.addEventListener('click',()=>{const trade=(window.tvChartTrades||[])[Number(b.dataset.focusTrade)];if(trade){focusTrade(trade);showSidePanel(null);}}));
  }
  function evaluateAlerts(price){let changed=false;state.alerts.forEach(a=>{if(a.triggered){return;}const last=Number(a.lastPrice);if((a.condition==='above'&&last<a.price&&price>=a.price)||(a.condition==='below'&&last>a.price&&price<=a.price)){a.triggered=true;a.triggeredAt=Date.now();changed=true;}a.lastPrice=price;});if(changed){savePrefs();if(state.sidePanel==='alerts')renderSidePanel();}}
  function tradeTime(t,key){const value=t[key]||t.opened_at;const ms=Date.parse(value||'');return Number.isFinite(ms)?ms:0;}
  function renderTradesPanel(){
    const trades=window.tvChartTrades||[],ignored=new Set(['PENDING','CANCELLED']);
    const open=trades.map((t,i)=>({t,i})).filter(x=>String(x.t.status||'').toUpperCase()==='OPEN').sort((a,b)=>tradeTime(b.t,'opened_at')-tradeTime(a.t,'opened_at'));
    const closed=trades.map((t,i)=>({t,i})).filter(x=>!ignored.has(String(x.t.status||'').toUpperCase())&&String(x.t.status||'').toUpperCase()!=='OPEN').sort((a,b)=>tradeTime(b.t,'closed_at')-tradeTime(a.t,'closed_at'));
    const realized=closed.reduce((sum,x)=>sum+Number(x.t.profit??0),0);
    const rows=(state.tradeTab==='open'?open:closed).map(({t,i})=>{
      const side=String(t.side||'').toUpperCase()==='BUY'?'BUY':'SELL',pnl=Number(t.profit??0),entry=t.entry,exit=t.exit_price,stop=t.stop,target=t.target;
      const channel=t.label||'',when=state.tradeTab==='open'?tradeTime(t,'opened_at'):tradeTime(t,'closed_at');
      const priceText=v=>Number.isFinite(Number(v))?priceFmt(v):'—',search=[side,t.status,channel,t.id].join(' ').toLowerCase();
      return `<button class="tv-trade-row ${state.focusedTradeId===tradeIdentity(t,i)?'focused':''}" data-focus-trade="${i}" data-trade-row="${esc(search)}"><span class="tv-trade-row-head"><b class="side-${side.toLowerCase()}">${side}</b><span>${Number(t.volume||0).toFixed(2)} lots${channel?` · ${esc(channel)}`:''}</span><strong class="${pnl>=0?'positive':'negative'}">${pnl>=0?'+':''}${pnl.toFixed(2)}</strong></span><span class="tv-trade-row-prices">Entry ${priceText(entry)}${state.tradeTab==='open'?` · SL ${priceText(stop)} · TP ${priceText(target)}`:` → Exit ${priceText(exit)}`}</span><span class="tv-trade-row-time">${when?new Date(when).toLocaleString('en-IN',{timeZone:'Asia/Kolkata',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',hour12:false})+' IST':'Time unavailable'}${t.id?` · #${esc(t.id)}`:''}</span></button>`;
    }).join('');
    return `<div class="tv-trade-summary"><div><b>${open.length}</b><span>Open now</span></div><div><b class="${realized>=0?'positive':'negative'}">${realized>=0?'+':''}${realized.toFixed(2)}</b><span>Closed P/L</span></div></div><div class="tv-trade-tabs"><button data-trade-tab="open" class="${state.tradeTab==='open'?'active':''}">Open <em>${open.length}</em></button><button data-trade-tab="closed" class="${state.tradeTab==='closed'?'active':''}">Completed <em>${trades.filter(x=>!ignored.has(String(x.status||'').toUpperCase())&&String(x.status||'').toUpperCase()!=='OPEN').length}</em></button></div><input id="tv-trade-search" class="tv-trade-search" type="search" placeholder="Search label, side, id" value="${esc(state.tradeQuery)}"><div class="tv-trade-list">${rows||`<p class="tv-trade-empty">${state.tradeTab==='open'?'No open positions right now.':'No completed trades recorded.'}</p>`}</div>`;
  }
  function tradeIdentity(t,i){return String(t.id||i);}
  function focusTrade(trade){
    const time=tradeTime(trade,trade.status==='OPEN'?'opened_at':'closed_at')/1000;if(!time||!state.raw.length)return;
    const i=state.raw.findIndex(b=>b.time>=time),index=i<0?state.raw.length-1:i,span=state.tf==='M1'?80:state.tf==='M5'?56:state.tf==='M15'?40:32;
    state.chart.timeScale().setVisibleLogicalRange({from:Math.max(0,index-span/2),to:Math.min(state.raw.length-1,index+span/2)});state.focusedTradeId=tradeIdentity(trade,(window.tvChartTrades||[]).indexOf(trade));state.focusedTrade=trade;drawOverlays();
  }
  function drawTradeMarkers(data) {
    if (!state.candle) return;
    const t = themeOptions(); const markers = [];
    if(state.showTradeMarkers){
      const buckets=new Map(),visible=state.chart?.timeScale().getVisibleRange(),trades=window.tvChartTrades||[];
      const candleTime=ms=>{const sec=Math.floor(ms/1000),i=firstBarAtOrAfter(state.raw,sec);if(i<0)return state.raw.at(-1)?.time??null;if(i===0)return state.raw[0]?.time;const left=state.raw[i-1],right=state.raw[i];return sec-left.time<=right.time-sec?left.time:right.time;};
      const add=(rawTime,kind,trade)=>{const time=candleTime(rawTime);if(time==null||(visible&&(time<Number(visible.from)||time>Number(visible.to))))return;const buy=String(trade.side||'').toUpperCase()==='BUY',key=`${time}:${kind}:${buy?'buy':'sell'}`,bucket=buckets.get(key)||{time,kind,buy,rows:[]};bucket.rows.push(trade);buckets.set(key,bucket);};
      trades.filter(x=>!['OPEN','PENDING','CANCELLED'].includes(String(x.status||'').toUpperCase())).forEach(x=>{const opened=Date.parse(x.opened_at||''),closed=Date.parse(x.closed_at||'');if(Number.isFinite(opened))add(opened,'entry',x);if(Number.isFinite(closed))add(closed,'exit',x);});
      buckets.forEach(g=>{const color=g.kind==='exit'?(g.rows.reduce((n,x)=>n+Number(x.profit??0),0)>=0?t.up:t.down):(g.buy?t.up:t.down);markers.push({time:g.time,position:g.kind==='entry'?(g.buy?'belowBar':'aboveBar'):(g.buy?'aboveBar':'belowBar'),color,shape:g.kind==='entry'?(g.buy?'arrowUp':'arrowDown'):'circle',text:g.rows.length>1?String(g.rows.length):''});});
    }
    try {
      if (!state.markers || state.markerSeries !== state.candle) { state.markers = LightweightCharts.createSeriesMarkers(state.candle, []); state.markerSeries = state.candle; }
      state.markers.setMarkers(markers.sort((a, b) => a.time - b.time));
    } catch (_) { /* duplicate event bars are cosmetic */ }
  }
  function drawOverlays() {
    if(state.overlayFrame)return;
    state.overlayFrame=requestAnimationFrame(()=>{
      state.overlayFrame=0;
      // Keep both SVG layers in the same frame as the chart's range update.
      drawDrawingsNow();
      drawOverlaysNow();
    });
  }
  function drawDrawingPreview() {
    if(state.drawingFrame)return;
    state.drawingFrame=requestAnimationFrame(()=>{state.drawingFrame=0;drawDrawingsNow();});
  }
  function drawDrawingsNow() {
    const host=$('#tv-main-chart'),svg=$('#tv-chart-overlay');if(!host||!svg||!state.chart||!state.candle)return;
    const w=host.clientWidth,h=host.clientHeight;svg.setAttribute('viewBox',`0 0 ${w} ${h}`);svg.setAttribute('width',w);svg.setAttribute('height',h);
    const parts=[`<defs><marker id="tv-arrowhead" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth"><path d="M0 0 L8 4 L0 8 Z" fill="#2962ff"/></marker><clipPath id="tv-draw-plot"><rect x="0" y="0" width="${w}" height="${Math.max(0,h-28)}"/></clipPath></defs>`];
    if(!state.hidden){state.drawings.forEach((d,index)=>{if(d.hidden)return;const part=drawSvg(d,index,w,h);if(part)parts.push(part);});if(state.pending?.length){const gesture=state.drawGesture?.tool==='path'?state.drawGesture:null,base=gesture?[...(gesture.prior||[]),gesture.start]:state.pending,previewPoints=state.tool==='path'&&state.pathPreview?[...base,state.pathPreview]:state.pending;const p=drawSvg({tool:state.tool,points:previewPoints},-1,w,h,true);if(p)parts.push(p);}}
    const cursor=state.drawCursor,right=Math.max(0,w-70),bottom=Math.max(0,h-28);
    if(state.tool!=='cursor'&&state.tool!=='eraser'&&cursor&&cursor.x>=0&&cursor.x<=right&&cursor.y>=0&&cursor.y<=bottom)parts.push(`<g class="tv-drawing-crosshair" pointer-events="none"><path d="M 0 ${cursor.y} H ${right} M ${cursor.x} 0 V ${bottom}" fill="none" stroke="#697386" stroke-opacity=".9" stroke-width="1" stroke-dasharray="3 3"/><circle cx="${cursor.x}" cy="${cursor.y}" r="2" fill="#fff" stroke="#697386" stroke-width="1"/></g>`);
    svg.innerHTML=`${parts[0]}<g clip-path="url(#tv-draw-plot)">${parts.slice(1).join('')}</g>`;
    paintSelectedDrawingPopup();
  }
  function drawOverlaysNow() {
    const host = $('#tv-main-chart'), svg = $('#tv-market-overlay'); if (!host || !svg || !state.chart || !state.candle) return;
    const w = host.clientWidth, h = host.clientHeight; svg.setAttribute('viewBox', `0 0 ${w} ${h}`); svg.setAttribute('width', w); svg.setAttribute('height', h);
    const parts = [`<defs><marker id="tv-arrowhead" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="strokeWidth"><path d="M0 0 L8 4 L0 8 Z" fill="#2962ff"/></marker><clipPath id="tv-market-plot"><rect x="0" y="0" width="${w}" height="${Math.max(0,h-28)}"/></clipPath></defs>`], visible = state.chart.timeScale().getVisibleRange();
    if (!state.hidden && (state.showZones || state.showManualZones || state.showImportantZones)) {
      const colors={D1:'#9c5fdc',H4:'#3579dc',H1:'#23a594',M15:'#df8b23',M5:'#cd4c70'},dark=document.documentElement.dataset.theme==='dark',tagBg=dark?'rgba(16,21,28,.92)':'rgba(255,255,255,.92)',right=Math.max(0,w-70),barTimes=state.raw;
      cachedImportantChartZones().forEach(z=>{
        if(!Number.isFinite(z.low)||!Number.isFinite(z.high))return;
        const yHigh=state.candle.priceToCoordinate(z.high),yLow=state.candle.priceToCoordinate(z.low);if(yHigh==null||yLow==null)return;
        const rawTop=Math.min(yHigh,yLow),rawBottom=Math.max(yHigh,yLow);if(rawBottom<0||rawTop>h)return;
        const activeDrag=state.zoneDrag?.id===z.manualId?state.zoneDrag:null;
        const zoneLow=activeDrag?.moved&&Number.isFinite(activeDrag.nextLow)?activeDrag.nextLow:z.low,zoneHigh=activeDrag?.moved&&Number.isFinite(activeDrag.nextHigh)?activeDrag.nextHigh:z.high;
        const manual=z.kind==='manual',first=timeFrom(z.first_touch||''),barIndex=Number.isFinite(first)?firstBarAtOrAfter(barTimes,first):-1;
        if(!manual&&Number.isFinite(first)&&visible&&first>Number(visible.to))return;
        let xStart=barIndex<0?0:(barTimes[barIndex].time<Number(visible?.from)?0:(state.chart.timeScale().timeToCoordinate(barTimes[barIndex].time)??0));
        // Manual zones may be anchored in the chart's forward space. Map that
        // timestamp directly so it does not get mistaken for an old zone at x=0.
        const span=manual?zoneSpan(z,activeDrag):null;
        if(manual&&Number.isFinite(span.start))xStart=drawingTimeCoordinate(span.start)??xStart;
        // A saved zone stops at its end time; only zones without one run to the right edge.
        let xEnd=right;
        if(manual&&Number.isFinite(span.end)){const xe=drawingTimeCoordinate(span.end);if(xe!=null)xEnd=Math.min(right,xe);}
        if(manual&&(xStart>right||xEnd<0||xEnd<=xStart))return;
        const displayHigh=manual?state.candle.priceToCoordinate(zoneHigh):yHigh,displayLow=manual?state.candle.priceToCoordinate(zoneLow):yLow;
        const x=Math.max(0,Math.min(right,xStart)),top=Math.max(0,Math.min(displayHigh,displayLow)),bottom=Math.min(h,Math.max(displayHigh,displayLow)),height=Math.max(2,bottom-top),confluent=z.also.length>0,color=manual?(z.color||'#e0b83f'):(colors[z.tf]||'#89909d');
        const opacity=manual ? Math.max(0,Math.min(1,Number(z.opacity??.16))) : confluent ? .18 : .12,stroke=manual?'.98':confluent?'.96':'.88',lineWidth=confluent||manual?2:1.4,role=z.role==='inside'?'IN ZONE':String(z.role||'').toUpperCase(),timeframes=z.timeframes.length?z.timeframes.join('+'):z.tf;
        const plan=z.role==='support'?'wait reclaim + M5 upshift':z.role==='resistance'?'wait reject + M5 downshift':'wait for an edge reaction';
        const label=manual?(z.group==='algo'?`${String(z.side||'').toUpperCase()} ${z.tf}${z.flip?' · FLIP':''}`:z.group==='important'?'IMPORTANT ZONE':'YOUR ZONE'):`${role} ${timeframes} · ${z.touches} visits · ${plan}`;
        parts.push(`<rect x="${x}" y="${top}" width="${Math.max(1,xEnd-x)}" height="${height}" fill="${color}" fill-opacity="${opacity}"/>`);
        const dash=!manual&&z.role==='resistance'?' stroke-dasharray="5 3"':!manual&&z.role==='inside'?' stroke-dasharray="2 3"':'';
        const rightEdge=xEnd<right?` M ${xEnd-.5} ${top} V ${bottom}`:'';
        parts.push(`<path d="M ${x} ${top+.5} H ${xEnd} M ${x} ${bottom-.5} H ${xEnd} M ${x+.5} ${top} V ${bottom}${rightEdge}" fill="none" stroke="${color}" stroke-opacity="${stroke}" stroke-width="${lineWidth}"${dash}/>`);
        if(height>=12){const labelWidth=Math.min(xEnd-x,Math.min(420,label.length*5.9+12));parts.push(`<rect x="${x+1}" y="${Math.max(0,top-10)}" width="${Math.max(0,labelWidth)}" height="13" fill="${tagBg}"/><text x="${x+5}" y="${Math.max(10,top+1)}" fill="${color}" font-size="10" font-weight="600">${esc(label)}</text>`);}
      });
    }
    const tx = seconds => {
      if (!visible || !Number.isFinite(seconds)) return null;
      const t = Math.max(Number(visible.from), Math.min(Number(visible.to), seconds));
      const x = state.chart.timeScale().timeToCoordinate(t);
      return x == null ? (seconds < Number(visible.from) ? 0 : seconds > Number(visible.to) ? Math.max(0,w-70) : null) : Math.max(0,Math.min(w-70,x));
    };
    if(!state.hidden && state.showOpenTrades){
      const plotRight=Math.max(0,w-70),groups=new Map(),labels=[],openTrades=(window.tvChartTrades||[]).filter(t=>String(t.status||'').toUpperCase()==='OPEN'),pillBg=document.documentElement.dataset.theme==='dark'?'#171b24':'#fff';
      openTrades.forEach(t=>{
        const entryRaw=t.entry,entry=entryRaw==null?NaN:Number(entryRaw);
        if(!Number.isFinite(entry))return;
        // Group positions that share the same displayed entry price.
        const key=entry.toFixed(2),group=groups.get(key)||{entry,opened:Infinity,pnl:0};
        const opened=timeFrom(t.opened_at||'');
        if(Number.isFinite(opened))group.opened=Math.min(group.opened,opened);
        group.pnl+=Number(t.profit||0);groups.set(key,group);
      });
      const current=Number(state.lastQuote??window.tvData?.feed?.bid??window.tvData?.feed?.ask),currentY=Number.isFinite(current)?state.candle.priceToCoordinate(current):null;
      groups.forEach(group=>{
        const yEntry=state.candle.priceToCoordinate(group.entry);if(yEntry==null)return;
        const xStart=Number.isFinite(group.opened)?(tx(group.opened)??(group.opened/1000<Number(visible?.from)?0:plotRight)):0,x=Math.min(xStart,plotRight);
        parts.push(`<line x1="${x}" y1="${yEntry}" x2="${plotRight}" y2="${yEntry}" stroke="#89909d" stroke-opacity=".78" stroke-width="1.4"/>`);
        labels.push({y:currentY??yEntry,text:`${group.pnl>=0?'+':''}$${group.pnl.toFixed(2)}`,color:group.pnl>=0?'#089981':'#f23645'});
      });
      const currentPnl=openTrades.reduce((sum,t)=>sum+Number(t.profit||0),0);
      if(Number.isFinite(current)&&openTrades.length){const y=state.candle.priceToCoordinate(current);if(y!=null){parts.push(`<line x1="0" y1="${y}" x2="${plotRight}" y2="${y}" stroke="#89909d" stroke-opacity=".55" stroke-width="1" stroke-dasharray="3 3"/>`);labels.push({y,text:`P/L ${currentPnl>=0?'+':''}$${currentPnl.toFixed(2)}`,color:currentPnl>=0?'#089981':'#f23645'});}}
      labels.sort((a,b)=>a.y-b.y);
      const gap=Math.min(20,Math.max(14,(h-24)/Math.max(1,labels.length-1))),minY=12,maxY=Math.max(minY,h-10);
      labels.forEach((label,i)=>{label.labelY=Math.max(i?labels[i-1].labelY+gap:minY,Math.min(maxY,label.y));});
      if(labels.length&&labels.at(-1).labelY>maxY){labels.at(-1).labelY=maxY;for(let i=labels.length-2;i>=0;i--)labels[i].labelY=Math.min(labels[i].labelY,labels[i+1].labelY-gap);}
      labels.forEach(label=>{const tw=Math.min(124,label.text.length*6+12),lx=5,ly=Math.max(minY,Math.min(maxY,label.labelY));parts.push(`<rect x="${lx}" y="${ly-8}" width="${tw}" height="16" rx="8" fill="${pillBg}" fill-opacity=".96" stroke="#89909d" stroke-opacity=".45"/><text x="${lx+6}" y="${ly+3}" fill="${label.color}" font-size="10" font-weight="700">${esc(label.text)}</text>`);});
      const focus=state.focusedTrade;
      if(focus&&String(focus.status||'').toUpperCase()!=='OPEN'){const eRaw=focus.entry,xRaw=eRaw==null?NaN:Number(eRaw),entryMs=Date.parse(focus.opened_at||''),exitMs=Date.parse(focus.closed_at||''),exitRaw=focus.exit_price,exitPrice=exitRaw==null?NaN:Number(exitRaw),isBuy=String(focus.side||'').toUpperCase()==='BUY',c=isBuy?'#089981':'#f23645';
        if(Number.isFinite(xRaw)&&Number.isFinite(entryMs)){const x1=tx(entryMs/1000)??(entryMs/1000<Number(visible?.from)?0:null),y1=state.candle.priceToCoordinate(xRaw);let x2=Number.isFinite(exitMs)?(tx(exitMs/1000)??(exitMs/1000>Number(visible?.to)?plotRight:null)):plotRight,y2=Number.isFinite(exitPrice)?state.candle.priceToCoordinate(exitPrice):y1;if(x1!=null&&x2!=null&&y1!=null&&y2!=null){const label=`${isBuy?'BUY':'SELL'} ${Number(focus.volume||0).toFixed(2)} · ${Number(focus.profit??0)>=0?'+':''}$${Number(focus.profit??0).toFixed(2)}`,lx=Math.max(4,Math.min(plotRight-150,x2-72)),ly=Math.max(12,Math.min(h-10,y2-20));parts.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="2" stroke-dasharray="4 3"/><path d="M ${x1} ${y1-6} L ${x1-5} ${y1+4} L ${x1+5} ${y1+4} Z" fill="${c}"/>${Number.isFinite(exitMs)?`<circle cx="${x2}" cy="${y2}" r="5" fill="${c}" stroke="#fff" stroke-width="1.5"/>`:''}<rect x="${lx}" y="${ly}" width="144" height="16" rx="3" fill="${c}"/><text x="${lx+5}" y="${ly+11}" fill="#fff" font-size="9" font-weight="600">${esc(label)}</text>`);}}
      }
    }
    if (!state.hidden && state.showObFvg && visible) {
      const colors = { bullish: '#089981', bearish: '#f23645' },seen=new Set();
      const selected=[];
      for(const z of rankedObFvgZones()){
        if(z.endAt<Number(visible.from)*1000||z.createdAt>Number(visible.to)*1000)continue;
        const key=`${z.side}:${z.kind}`;if(seen.has(key))continue;
        seen.add(key);selected.push(z);if(selected.length===4)break;
      }
      selected.forEach(z => {
        const x1=tx(z.createdAt/1000), x2=tx(z.endAt/1000), y1=state.candle.priceToCoordinate(z.high), y2=state.candle.priceToCoordinate(z.low);
        if(x1==null||x2==null||y1==null||y2==null||x2<=x1)return;
        const top=Math.max(0,Math.min(y1,y2)), bottom=Math.min(h,Math.max(y1,y2)), rh=Math.max(2,bottom-top), color=colors[z.side]||'#89909d';
        const dash=z.kind==='FVG'?' stroke-dasharray="4 3"':'';
        parts.push(`<rect x="${x1}" y="${top}" width="${Math.max(1,x2-x1)}" height="${rh}" fill="${color}" fill-opacity="${z.kind==='OB'?'.13':'.09'}" stroke="${color}" stroke-opacity="${z.state==='active'?'.72':'.36'}" stroke-width="${z.kind==='OB'?1.4:1}"${dash}/>`);
        if(z.state==='active'&&rh>=15&&x2-x1>=58)parts.push(`<text x="${x1+4}" y="${Math.min(bottom-3,top+12)}" fill="${color}" font-size="10" font-weight="600">${z.tf} ${z.side==='bullish'?'BULL':'BEAR'} ${z.kind==='OB'?'OB':`FVG ${Math.round(z.maxFill*100)}%`}</text>`);
      });
    }
    if (!state.hidden && state.showLiquidity) {
      const h1=window.tvZonePayload?.timeframes?.H1;
      const groups=[...(h1?.validated||[]),...(h1?.not_validated||[])].filter(z=>Number(z.touches||0)>=4)
        .sort((a,b)=>Number(b.touches||0)-Number(a.touches||0)).slice(0,6);
      groups.forEach(z=>{
        const y1=state.candle.priceToCoordinate(Number(z.high)),y2=state.candle.priceToCoordinate(Number(z.low));if(y1==null||y2==null)return;
        const top=Math.max(0,Math.min(y1,y2)),bottom=Math.min(h,Math.max(y1,y2)),color=z.validated?(z.role==='support'?'#23a594':'#f23645'):'#89909d';
        parts.push(`<rect x="0" y="${top}" width="${Math.max(0,w-70)}" height="${Math.max(3,bottom-top)}" fill="${color}" fill-opacity="${z.validated?'.11':'.07'}" stroke="${color}" stroke-opacity=".62" stroke-width="1"${z.validated?'':' stroke-dasharray="5 3"'}/>`);
        if(bottom-top>=12)parts.push(`<text x="5" y="${Math.min(bottom-2,top+11)}" fill="${color}" font-size="10">${z.validated?(z.role==='support'?'SUPPORT':'RESISTANCE'):'NOT VALIDATED'} · ${Number(z.touches||0)} touches</text>`);
      });
    }
    svg.innerHTML = `${parts[0]}<g clip-path="url(#tv-market-plot)">${parts.slice(1).filter(Boolean).join('')}</g>`;
  }
  function drawSvg(d, index, w, h, preview = false) {
    const pts = d.points || [], xy = pts.map(p => ({ x: drawingTimeCoordinate(p.time), y: state.candle.priceToCoordinate(p.price), p }));
    if (!xy.length || xy.some(p => p.x == null || p.y == null)) return '';
    const color = CSS.supports('color',String(d.color||'')) ? d.color : '#2962ff',fillColor=CSS.supports('color',String(d.fillColor||''))?d.fillColor:color,width = Math.max(1,Math.min(6,Number(d.width)||2)), dash = d.lineStyle==='dotted'?'stroke-dasharray="2 4"':d.lineStyle==='dashed'||preview?'stroke-dasharray="5 4"':'';
    const selected = !preview && state.selectedDrawing === d.id,canEdit=!state.locked&&!d.locked;
    const wrap = content => `<g data-drawing-index="${index}" class="tv-drawing${selected ? ' selected' : ''}" style="pointer-events:all;cursor:${canEdit ? 'move' : 'default'}">${content}${selected&&canEdit ? xy.map((p,i) => `<circle data-point-index="${i}" cx="${p.x}" cy="${p.y}" r="4" fill="#fff" stroke="${color}" stroke-width="2" style="cursor:crosshair"/>`).join('') : ''}</g>`;
    if(d.tool==='path'||d.tool==='brush'){const dPath=xy.map((p,i)=>`${i?'L':'M'}${p.x},${p.y}`).join(' ');return wrap(`<path d="${dPath}" fill="none" stroke="transparent" stroke-width="12"/><path d="${dPath}" fill="none" stroke="${color}" stroke-width="${d.tool==='brush'?width+2:width}" stroke-linecap="round" stroke-linejoin="round" ${dash}/>`);}
    if (d.tool === 'hline' || d.tool === 'hray') { const p = xy[0], x1 = d.tool === 'hline' ? 0 : p.x; return wrap(`<line x1="${x1}" y1="${p.y}" x2="${w - 70}" y2="${p.y}" stroke="transparent" stroke-width="12"/><line x1="${x1}" y1="${p.y}" x2="${w - 70}" y2="${p.y}" stroke="${color}" stroke-width="${width}" ${dash}/>`); }
    if (d.tool === 'vline') { const p = xy[0]; return wrap(`<line x1="${p.x}" y1="0" x2="${p.x}" y2="${h}" stroke="transparent" stroke-width="12"/><line x1="${p.x}" y1="0" x2="${p.x}" y2="${h}" stroke="${color}" stroke-width="2" ${dash}/>`); }
    if(d.tool==='crossline'){const a=xy[0];return wrap(`<line x1="0" y1="${a.y}" x2="${w-70}" y2="${a.y}" stroke="${color}" stroke-width="${width}" ${dash}/><line x1="${a.x}" y1="0" x2="${a.x}" y2="${h}" stroke="${color}" stroke-width="${width}" ${dash}/>`);}
    if(d.tool==='fibtime'){const a=xy[0],levels=[1,2,3,5,8,13];return wrap(levels.map(n=>{const x=drawingTimeCoordinate(x2Time(a.p.time,n));if(x==null)return '';return `<line x1="${x}" y1="0" x2="${x}" y2="${h}" stroke="${color}" stroke-width="1" ${dash}/><text x="${x+3}" y="14" fill="${color}" font-size="10">${n}</text>`}).join(''));}
    if(d.tool==='icon')return wrap(`<circle cx="${xy[0].x}" cy="${xy[0].y}" r="11" fill="${color}"/><text x="${xy[0].x}" y="${xy[0].y+4}" text-anchor="middle" fill="#fff" font-size="12">${esc(d.text||'★')}</text>`);
    if (d.tool === 'text'||d.tool==='callout') { const a=xy[0], label = esc(d.text || (d.tool==='callout'?'Note':'Text')); const widthBox=Math.max(60,label.length*7+16);return wrap(`<rect x="${a.x-5}" y="${a.y-20}" width="${widthBox}" height="27" rx="4" fill="${color}" fill-opacity=".12" stroke="${color}" stroke-width="1"/><text x="${a.x+3}" y="${a.y-2}" fill="${color}" font-size="12" font-weight="600">${label}</text>`); }
    if (xy.length < 2) return '';
    const [a, b] = xy;
    if(d.tool==='zone'){const y1=Math.min(a.y,b.y),rh=Math.abs(a.y-b.y);return wrap(`<rect x="${a.x}" y="${y1}" width="${Math.max(1,w-70-a.x)}" height="${Math.max(1,rh)}" fill="#e0b83f" fill-opacity=".16" stroke="#e0b83f" stroke-width="1" stroke-dasharray="5 3"/>`);}
    if (d.tool === 'rect'||d.tool==='priceRange'||d.tool==='dateRange') {const x1=Math.min(a.x,b.x),y1=Math.min(a.y,b.y),rw=Math.abs(a.x-b.x),rh=Math.abs(a.y-b.y),rectX=d.tool==='rect'&&d.extendLeft?0:x1,rectRight=d.tool==='rect'&&d.extendRight?w-70:x1+Math.max(1,rw);if(d.tool==='dateRange')return wrap(`<rect x="${x1}" y="0" width="${Math.max(1,rw)}" height="${h}" fill="${fillColor}" fill-opacity="${d.opacity??.06}" stroke="${color}" stroke-width="1" ${dash}/>`);const label=d.tool==='priceRange'?`${priceFmt(Math.abs(b.p.price-a.p.price))} (${(Math.abs((b.p.price-a.p.price)/(a.p.price||1))*100).toFixed(2)}%)`:'';return wrap(`<rect x="${rectX}" y="${y1}" width="${Math.max(1,rectRight-rectX)}" height="${Math.max(1,rh)}" fill="${fillColor}" fill-opacity="${d.opacity??.08}" stroke="${color}" stroke-width="${width}" ${dash}/><text x="${rectX+5}" y="${y1+14}" fill="${color}" font-size="10">${label}</text>`);}
    if (d.tool === 'ellipse') return wrap(`<ellipse cx="${(a.x+b.x)/2}" cy="${(a.y+b.y)/2}" rx="${Math.abs(a.x-b.x)/2}" ry="${Math.abs(a.y-b.y)/2}" fill="${fillColor}" fill-opacity="${d.opacity??.08}" stroke="${color}" stroke-width="${width}"/><ellipse cx="${(a.x+b.x)/2}" cy="${(a.y+b.y)/2}" rx="${Math.max(3,Math.abs(a.x-b.x)/2)}" ry="${Math.max(3,Math.abs(a.y-b.y)/2)}" fill="transparent" fill-opacity=".001" stroke="transparent" stroke-width="12"/>`);
    if(d.tool==='triangle'){const pts=`${a.x},${b.y} ${(a.x+b.x)/2},${a.y} ${b.x},${b.y}`;return wrap(`<polygon points="${pts}" fill="${fillColor}" fill-opacity="${d.opacity??.08}" stroke="${color}" stroke-width="${width}" ${dash}/>`);}
    if(d.tool==='regression'){const lo=Math.min(a.p.time,b.p.time),hi=Math.max(a.p.time,b.p.time),bars=state.raw.filter(r=>r.time>=lo&&r.time<=hi);if(bars.length<2)return wrap(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${color}" stroke-width="${width}" ${dash}/>`);const n=bars.length,mx=(n-1)/2,ys=bars.map(r=>r.close),my=ys.reduce((s,v)=>s+v,0)/n,slope=ys.reduce((s,y,i)=>s+(i-mx)*(y-my),0)/(ys.reduce((s,_,i)=>s+(i-mx)**2,0)||1),res=ys.map((y,i)=>y-(my+slope*(i-mx))),dev=Math.sqrt(res.reduce((s,v)=>s+v*v,0)/n),x1=state.chart.timeScale().timeToCoordinate(bars[0].time),x2=state.chart.timeScale().timeToCoordinate(bars.at(-1).time),mid1=state.candle.priceToCoordinate(my+slope*(0-mx)),mid2=state.candle.priceToCoordinate(my+slope*(n-1-mx)),top1=state.candle.priceToCoordinate(my+slope*(0-mx)+2*dev),top2=state.candle.priceToCoordinate(my+slope*(n-1-mx)+2*dev),bot1=state.candle.priceToCoordinate(my+slope*(0-mx)-2*dev),bot2=state.candle.priceToCoordinate(my+slope*(n-1-mx)-2*dev);if([x1,x2,mid1,mid2,top1,top2,bot1,bot2].some(v=>v==null))return '';return wrap(`<polygon points="${x1},${top1} ${x2},${top2} ${x2},${bot2} ${x1},${bot1}" fill="${color}" fill-opacity="${d.opacity??.06}" stroke="${color}" stroke-width="${width}" ${dash}/><line x1="${x1}" y1="${mid1}" x2="${x2}" y2="${mid2}" stroke="${color}" stroke-width="${width}" ${dash}/>`);}
    if(d.tool==='parallel'||d.tool==='pitchfork') {if(xy.length<3)return wrap(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${color}" stroke-width="${width}" ${dash}/>`);const c=xy[2],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy)||1,off=((c.x-a.x)*(-dy)+(c.y-a.y)*dx)/len,ox=dy/len*off,oy=-dx/len*off;if(d.tool==='pitchfork'){const mx=(a.x+b.x)/2,my=(a.y+b.y)/2;return wrap(`<line x1="${a.x}" y1="${a.y}" x2="${mx+ox}" y2="${my+oy}" stroke="${color}" stroke-width="${width}" ${dash}/><line x1="${b.x}" y1="${b.y}" x2="${mx+ox}" y2="${my+oy}" stroke="${color}" stroke-width="${width}" ${dash}/><line x1="${mx}" y1="${my}" x2="${c.x}" y2="${c.y}" stroke="${color}" stroke-width="${width}" ${dash}/>`);}return wrap(`<polygon points="${a.x},${a.y} ${b.x},${b.y} ${b.x+ox},${b.y+oy} ${a.x+ox},${a.y+oy}" fill="${color}" fill-opacity="${d.opacity??.06}" stroke="${color}" stroke-width="${width}" ${dash}/><line x1="${a.x+ox}" y1="${a.y+oy}" x2="${b.x+ox}" y2="${b.y+oy}" stroke="${color}" stroke-width="${width}" ${dash}/>`);}
    if(d.tool==='fibext'&&xy.length>=3){const c=xy[2],levels=[0,1,1.272,1.618,2,2.618];return wrap(levels.map(f=>{const y=c.y+(b.y-a.y)*f;return `<line x1="${c.x}" y1="${y}" x2="${w-70}" y2="${y}" stroke="${color}" stroke-width="1" ${dash}/><text x="${c.x+4}" y="${y-3}" fill="${color}" font-size="10">${Math.round(f*1000)/10}%</text>`}).join(''));}
    if(d.tool==='fibFan'||d.tool==='gannFan'){const ratios=d.tool==='fibFan'?[.382,.5,.618,1]:[.125,.25,.5,1,2,4,8];return wrap(ratios.map(r=>{const ey=a.y+(b.y-a.y)*r,ex=w-70;return `<line x1="${a.x}" y1="${a.y}" x2="${ex}" y2="${ey+(ex-b.x)*(ey-a.y)/(b.x-a.x||1)}" stroke="${color}" stroke-width="1" ${dash}/><text x="${a.x+5}" y="${a.y+(b.y-a.y)*r-3}" fill="${color}" font-size="9">${d.tool==='fibFan'?`${Math.round(r*100)}%`: `${r}:1`}</text>`}).join(''));}
    if(d.tool==='fibChannel'&&xy.length>=3){const c=xy[2],dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy)||1,off=((c.x-a.x)*(-dy)+(c.y-a.y)*dx)/len,ox=dy/len*off,oy=-dx/len*off;return wrap([0,.236,.382,.5,.618,.786,1].map(f=>{const x1=a.x+ox*f,y1=a.y+oy*f,x2=b.x+ox*f,y2=b.y+oy*f;return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}" ${dash}/><text x="${x1+3}" y="${y1-3}" fill="${color}" font-size="9">${Math.round(f*100)}%</text>`}).join(''));}
    if(['longPosition','shortPosition'].includes(d.tool)){const entry=xy[0],stop=xy[1]||entry,target=xy[2]||entry,buy=d.tool==='longPosition',dir=buy?1:-1,size=Math.max(.01,Number(d.quantity)||1),current=Number(window.tvData?.feed?.bid??state.raw.at(-1)?.close??entry.p.price),pnl=(current-entry.p.price)*dir*size,pnlPct=(current-entry.p.price)*dir/(entry.p.price||1)*100,risk=Math.abs(entry.p.price-stop.p.price)*size,reward=(target.p.price-entry.p.price)*dir*size,rr=risk>0?Math.abs(reward/risk):0,top=Math.min(entry.y,stop.y),height=Math.max(2,Math.abs(entry.y-stop.y)),rewardTop=Math.min(entry.y,target.y),rewardH=Math.max(2,Math.abs(entry.y-target.y)),width=Math.max(72,Math.abs((xy.at(-1)||entry).x-entry.x)),labelWidth=250,labelX=Math.max(3,Math.min(w-labelWidth-8,entry.x+4)),labelY=Math.max(13,Math.min(h-28,rewardTop+13));return wrap(`<rect x="${entry.x}" y="${top}" width="${width}" height="${height}" fill="#f23645" fill-opacity=".13" stroke="#f23645"/><rect x="${entry.x}" y="${rewardTop}" width="${width}" height="${rewardH}" fill="#089981" fill-opacity=".13" stroke="#089981"/><rect x="${labelX-3}" y="${labelY-10}" width="${labelWidth}" height="26" rx="3" fill="${pnl>=0?'#089981':'#f23645'}" fill-opacity=".94"/><text x="${labelX+2}" y="${labelY}" fill="#fff" font-size="9" font-weight="600">${buy?'LONG':'SHORT'} · P&amp;L ${pnl>=0?'+':''}${priceFmt(pnl)} (${pnlPct>=0?'+':''}${pnlPct.toFixed(2)}%)</text><text x="${labelX+2}" y="${labelY+10}" fill="#fff" font-size="8">TP ${reward>=0?'+':''}${priceFmt(reward)} · SL -${priceFmt(risk)} · R/R ${rr.toFixed(2)} · Qty ${priceFmt(size)} units</text>`);}
    if(d.tool==='projection'&&xy.length>=3){const c=xy[2],dx=b.x-a.x,dy=b.y-a.y,endY=c.y+dy;return wrap(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${color}" stroke-width="${width}" ${dash}/><line x1="${b.x}" y1="${b.y}" x2="${c.x}" y2="${c.y}" stroke="${color}" stroke-width="${width}" ${dash}/><line x1="${c.x}" y1="${c.y}" x2="${c.x+dx}" y2="${endY}" stroke="${color}" stroke-width="${width}" ${dash}/><text x="${c.x+dx+4}" y="${endY}" fill="${color}" font-size="10">Projected ${priceFmt(c.p.price+(b.p.price-a.p.price))}</text>`);}
    if(d.tool==='abcd'&&xy.length>=4)return wrap(`<polyline points="${xy.map(p=>`${p.x},${p.y}`).join(' ')}" fill="none" stroke="${color}" stroke-width="${width}" ${dash}/>${xy.map((p,i)=>`<circle cx="${p.x}" cy="${p.y}" r="3" fill="${color}"/><text x="${p.x+4}" y="${p.y-4}" fill="${color}" font-size="10">${'ABCD'[i]}</text>`).join('')}`);
    if(['trianglePattern','headShoulders','elliott'].includes(d.tool)){const labels=d.tool==='trianglePattern'?['1','2','3']:d.tool==='headShoulders'?['LS','H','RS','N','N']:['0','1','2','3','4','5'];return wrap(`<polyline points="${xy.map(p=>`${p.x},${p.y}`).join(' ')}" fill="none" stroke="${color}" stroke-width="${width}" ${dash}/>${xy.map((p,i)=>`<circle cx="${p.x}" cy="${p.y}" r="3" fill="${color}"/><text x="${p.x+4}" y="${p.y-4}" fill="${color}" font-size="10">${labels[i]}</text>`).join('')}`);}
    if (d.tool === 'fib') { const levels = d.levels || [0,.236,.382,.5,.618,.786,1]; return wrap(levels.map(f => { const y = a.y + (b.y-a.y)*f; return `<line x1="${Math.min(a.x,b.x)}" y1="${y}" x2="${w-70}" y2="${y}" stroke="transparent" stroke-width="10"/><line x1="${Math.min(a.x,b.x)}" y1="${y}" x2="${w-70}" y2="${y}" stroke="${color}" stroke-width="1" opacity=".82" ${dash}/><text x="${Math.min(a.x,b.x)+4}" y="${y-3}" fill="${color}" font-size="10">${Math.round(f*1000)/10}%</text>`; }).join('')); }
    if (d.tool === 'measure') { const delta = b.p.price - a.p.price, bars = Math.abs(state.raw.findIndex(x=>x.time===b.p.time)-state.raw.findIndex(x=>x.time===a.p.time)); return wrap(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="transparent" stroke-width="12"/><line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${color}" stroke-width="2" ${dash}/><text x="${b.x+5}" y="${b.y-5}" fill="${color}" font-size="11">${delta >= 0 ? '+' : ''}${priceFmt(delta)} (${(delta/(a.p.price||1)*100).toFixed(2)}%) · ${bars} bars</text>`); }
    const isRay=d.tool==='ray',isExtended=d.tool==='extended',span=w-70,dx=b.x-a.x,dy=b.y-a.y,slope=dy/(dx||1),x1=isExtended?0:a.x,x2=isRay||isExtended?span:b.x,y1=isExtended?a.y-slope*a.x:a.y,y2=isRay||isExtended?a.y+slope*(span-a.x):b.y;
    const line=`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="${width}" ${dash}/>`;
    const arrowHead=d.tool==='arrow'?(()=>{const ang=Math.atan2(y2-y1,x2-x1),len=10,half=5,px=x2-len*Math.cos(ang),py=y2-len*Math.sin(ang),lx=px+half*Math.sin(ang),ly=py-half*Math.cos(ang),rx=px-half*Math.sin(ang),ry=py+half*Math.cos(ang);return `<polygon points="${x2},${y2} ${lx},${ly} ${rx},${ry}" fill="${color}"/>`})():'';
    if(d.tool==='angle'){const deg=(Math.atan2(-dy,dx)*180/Math.PI).toFixed(1);return wrap(`${line}<text x="${b.x+5}" y="${b.y-6}" fill="${color}" font-size="10">${deg}° · ${Math.abs(b.p.price-a.p.price).toFixed(2)}</text>`)}
    if(d.tool==='info')return wrap(`${line}<text x="${b.x+5}" y="${b.y-6}" fill="${color}" font-size="10">${priceFmt(b.p.price-a.p.price)} · ${Math.abs(state.raw.findIndex(x=>x.time===b.p.time)-state.raw.findIndex(x=>x.time===a.p.time))} bars</text>`);
    return wrap(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="transparent" stroke-width="12"/>${line}${arrowHead}`);
  }
  function x2Time(time, bars){const i=state.raw.findIndex(r=>r.time===time);return state.raw[Math.min(state.raw.length-1,Math.max(0,i+bars))]?.time||time;}

  function addStudy(name) {
    if (state.studies.some(x => x.name === name)) return;
    state.studies.push({ name, color: COLORS[(state.studies.length + 1) % COLORS.length], length: ['RSI','ATR','Stochastic','CCI','Williams %R','Rate of Change','ADX'].includes(name)?14:20, smooth:3, mult: 2, series: [] });
    renderMain(window.tvData); savePrefs(); $('#tv-indicator-menu').hidden = true;
  }
  function removeStudy(name) {
    const removed = state.studies.find(x => x.name === name);
    for (const series of removed?.series || []) { try { state.chart.removeSeries(series); } catch (_) {} }
    state.studies = state.studies.filter(x => x.name !== name); state.studySignature = '__reset__';
    renderMain(window.tvData); savePrefs();
  }
  function paintStudyLegend() {
    const el = $('#tv-indicator-legend'); if (!el) return;
    el.innerHTML = state.studies.map(x => `<span><i style="--study-color:${x.color}"></i>${esc(x.name)}${x.name.includes('Average')||['RSI','ATR','Stochastic'].includes(x.name)?` ${x.length||20}`:''}<button data-settings-study="${esc(x.name)}" aria-label="Settings for ${esc(x.name)}">⚙</button><button data-remove-study="${esc(x.name)}" aria-label="Remove ${esc(x.name)}">×</button></span>`).join('');
    $$('[data-settings-study]',el).forEach(b=>b.addEventListener('click',()=>configureStudy(b.dataset.settingsStudy)));
    $$('[data-remove-study]', el).forEach(b => b.addEventListener('click', () => removeStudy(b.dataset.removeStudy)));
  }
  function configureStudy(name){const x=state.studies.find(s=>s.name===name);if(!x)return;if(!['Volume','VWAP','MACD'].includes(name)){const period=window.prompt(`${name} period`,String(x.length||20));if(period===null)return;const n=Number(period);if(!Number.isInteger(n)||n<1||n>500)return window.alert('Enter a whole number from 1 to 500.');x.length=n;}if(['Bollinger Bands','Keltner Channels'].includes(name)){const mult=window.prompt(name==='Bollinger Bands'?'Standard deviation multiplier':'ATR multiplier',String(x.mult||2));if(mult===null)return;const m=Number(mult);if(!Number.isFinite(m)||m<=0||m>10)return window.alert('Enter a multiplier greater than 0 and up to 10.');x.mult=m;}const color=window.prompt('Indicator color (CSS color)',x.color||'#2962ff');if(color)x.color=color;state.studySignature='';savePrefs();renderMain(window.tvData);}

  function paintObjectTree() {
    const tree = $('#tv-object-tree-list'); if (!tree) return;
    const drawings=state.drawings.map((d,i)=>`<div class="tv-object-row${state.selectedDrawing===d.id?' active':''}" data-object-row="${i}"><button class="tv-object-name" data-object-select="${i}" title="Select ${esc(d.tool)} drawing"><span class="tv-object-swatch" style="--object-color:${esc(d.color||'#2962ff')}"></span>${esc((d.name||d.tool||'Drawing').replace(/^./,x=>x.toUpperCase()))}${d.text?` · ${esc(d.text)}`:''}</button><button data-object-style="${i}" title="Drawing properties" aria-label="Drawing properties"><img src="vendor/chart-icons/settings.svg" alt=""></button><button data-object-hide="${i}" title="${d.hidden?'Show':'Hide'} drawing" aria-label="${d.hidden?'Show':'Hide'} drawing"><img src="vendor/chart-icons/eye.svg" alt=""></button><button data-object-delete="${i}" title="Delete drawing" aria-label="Delete drawing"><img src="vendor/chart-icons/trash.svg" alt=""></button></div>`).join('');
    const zones=(window.tvZoneEdits?.zones||[]).map(z=>`<div class="tv-object-row${state.selectedZoneId===z.id?' active':''}${z.hidden?' muted':''}" data-zone-row="${esc(z.id)}"><button class="tv-object-name" data-zone-select="${esc(z.id)}" title="Select your zone"><span class="tv-object-swatch" style="--object-color:${esc(z.color||'#e0b83f')}"></span>${z.source==='algo'?'Algo zone':'Your zone'}${z.tf?' '+esc(z.tf):''} · ${Number(z.low).toFixed(2)}–${Number(z.high).toFixed(2)}</button><button data-zone-lock="${esc(z.id)}" title="${z.locked?'Unlock':'Lock'} zone" aria-label="${z.locked?'Unlock':'Lock'} zone"><img src="vendor/chart-icons/lock.svg" alt=""></button><button data-zone-hide="${esc(z.id)}" title="${z.hidden?'Show':'Hide'} zone" aria-label="${z.hidden?'Show':'Hide'} zone"><img src="vendor/chart-icons/eye.svg" alt=""></button><button data-zone-delete="${esc(z.id)}" title="Delete zone" aria-label="Delete zone"><img src="vendor/chart-icons/trash.svg" alt=""></button></div>`).join('');
    tree.innerHTML=`${drawings?'<h4 class="tv-object-section-title">Drawings</h4>'+drawings:''}${zones?'<h4 class="tv-object-section-title">Your zones</h4>'+zones:''}${drawings||zones?'':'<p class="tv-object-empty">No drawings or zones yet</p>'}`;
    $$('[data-object-select]',tree).forEach(b=>b.addEventListener('click',()=>{const d=state.drawings[Number(b.dataset.objectSelect)];state.selectedZoneId=null;state.selectedZoneAnchor=null;state.selectedDrawing=d?.id||null;state.selectedDrawingAnchor=null;paintObjectTree();drawOverlays();}));
    $$('[data-object-style]',tree).forEach(b=>b.addEventListener('click',()=>configureDrawing(state.drawings[Number(b.dataset.objectStyle)])));
    $$('[data-object-hide]',tree).forEach(b=>b.addEventListener('click',()=>{const d=state.drawings[Number(b.dataset.objectHide)];if(d){pushUndoSnapshot();d.hidden=!d.hidden;savePrefs();paintObjectTree();drawOverlays();}}));
    $$('[data-object-delete]',tree).forEach(b=>b.addEventListener('click',()=>{const i=Number(b.dataset.objectDelete);pushUndoSnapshot();const [d]=state.drawings.splice(i,1);if(d?.id===state.drawingStyleTarget){state.drawingStyleTarget=null;$('#tv-drawing-style').hidden=true;}state.selectedDrawing=null;state.selectedDrawingAnchor=null;savePrefs();paintObjectTree();drawOverlays();}));
    $$('[data-zone-select]',tree).forEach(b=>b.addEventListener('click',()=>{state.selectedDrawing=null;state.selectedDrawingAnchor=null;state.selectedZoneId=b.dataset.zoneSelect;state.selectedZoneAnchor=null;paintObjectTree();drawOverlays();}));
    $$('[data-zone-lock]',tree).forEach(b=>b.addEventListener('click',()=>{const z=(window.tvZoneEdits?.zones||[]).find(x=>x.id===b.dataset.zoneLock);if(z)window.tvSaveZoneEdit?.({op:'update',id:z.id,locked:!z.locked}).then(()=>{paintObjectTree();drawOverlays();});}));
    $$('[data-zone-hide]',tree).forEach(b=>b.addEventListener('click',()=>{const z=(window.tvZoneEdits?.zones||[]).find(x=>x.id===b.dataset.zoneHide);if(z)window.tvSaveZoneEdit?.({op:'update',id:z.id,hidden:!z.hidden}).then(()=>{paintObjectTree();drawOverlays();});}));
    $$('[data-zone-delete]',tree).forEach(b=>b.addEventListener('click',()=>{const z=(window.tvZoneEdits?.zones||[]).find(x=>x.id===b.dataset.zoneDelete);if(z&&window.confirm(`Delete your zone ${Number(z.low).toFixed(2)}–${Number(z.high).toFixed(2)}?`))window.tvSaveZoneEdit?.({op:'delete',id:z.id}).then(()=>{if(state.selectedZoneId===z.id){state.selectedZoneId=null;state.selectedZoneAnchor=null;}paintObjectTree();drawOverlays();});}));
  }
  function paintSelectedDrawingPopup() {
    const popup=$('#tv-selected-object-popup'),host=$('#tv-main-chart'),drawing=state.drawings.find(d=>d.id===state.selectedDrawing),zone=(window.tvZoneEdits?.zones||[]).find(z=>z.id===state.selectedZoneId);
    if(!popup||!host||(!drawing&&!zone)||state.hidden||drawing?.hidden||(!drawing&&!zoneShown(zone))){if(popup)popup.hidden=true;return;}
    popup.hidden=false;
    const color= drawing?.color || zone?.color || '#e0b83f',isLocked=!!(drawing?.locked||zone?.locked),isHidden=!!(drawing?.hidden||zone?.hidden),shape=drawing&&['rect','ellipse','triangle','dateRange','priceRange'].includes(drawing.tool);
    popup.dataset.objectKind=drawing?'drawing':'zone';
    const colorInput=popup.querySelector('[data-selected-color]'),fillColor=popup.querySelector('[data-selected-fill-color]'),widthInput=popup.querySelector('[data-selected-width]'),lineInput=popup.querySelector('[data-selected-line]'),opacityInput=popup.querySelector('[data-selected-opacity]'),opacityOut=popup.querySelector('[data-selected-opacity-value]'),lock=popup.querySelector('[data-selected-lock]'),hide=popup.querySelector('[data-selected-hide]'),fillButton=popup.querySelector('[data-fill-toggle]');
    if(colorInput&&document.activeElement!==colorInput)colorInput.value=CSS.supports('color',color)?color:'#e0b83f';
    if(fillColor&&document.activeElement!==fillColor)fillColor.value=CSS.supports('color',drawing?.fillColor||color)?(drawing?.fillColor||color):color;
    if(widthInput&&drawing)widthInput.value=String(Math.max(1,Math.min(6,Number(drawing.width)||2)));
    if(lineInput&&drawing)lineInput.value=['solid','dashed','dotted'].includes(drawing.lineStyle)?drawing.lineStyle:'solid';
    if(opacityInput){const opacity=Math.round(Number(drawing?.opacity??zone?.opacity??.16)*100);opacityInput.value=String(Math.max(0,Math.min(100,opacity)));if(opacityOut)opacityOut.value=`${opacity}%`;}
    popup.querySelectorAll('[data-drawing-only]').forEach(el=>{el.hidden=!drawing;});
    if(fillButton)fillButton.hidden=!shape&&!zone;
    popup.querySelectorAll('[data-extend-only]').forEach(el=>{el.hidden=drawing?.tool!=='rect';});
    if(zone){popup.querySelector('[data-zone-low]').value=String(zone.low);popup.querySelector('[data-zone-high]').value=String(zone.high);}
    if(lock){lock.setAttribute('aria-pressed',String(isLocked));lock.title=isLocked?'Unlock selected object':'Lock selected object';lock.querySelector('img').src=`vendor/chart-icons/${isLocked?'lock':'lock'}.svg`;}
    if(hide){hide.setAttribute('aria-pressed',String(isHidden));hide.title=isHidden?'Show selected object':'Hide selected object';hide.querySelector('img').src='vendor/chart-icons/eye.svg';}
    popup.querySelector('[data-selected-settings]').title=drawing?'Drawing properties':'Edit zone prices';
    const hostRect=host.getBoundingClientRect(),size=popup.getBoundingClientRect();let anchorX,anchorY;
    if(drawing){const index=state.drawings.indexOf(drawing),node=$(`#tv-chart-overlay [data-drawing-index="${index}"]`),bounds=node?.getBoundingClientRect();anchorX=state.selectedDrawingAnchor?.x??(bounds?.left+bounds?.width/2||hostRect.left+hostRect.width/2);anchorY=state.selectedDrawingAnchor?.y??(bounds?.top||hostRect.top+40);}
    else{anchorX=state.selectedZoneAnchor?.x??hostRect.left+hostRect.width/2;anchorY=state.selectedZoneAnchor?.y??hostRect.top+48;}
    const minLeft=hostRect.left+6,maxLeft=Math.max(minLeft,hostRect.right-size.width-6),left=Math.max(minLeft,Math.min(maxLeft,anchorX-size.width/2));
    const above=anchorY-size.height-10,below=anchorY+10,top=above>=hostRect.top+4?above:Math.min(hostRect.bottom-size.height-4,below);
    popup.style.left=`${left}px`;popup.style.top=`${Math.max(hostRect.top+4,top)}px`;
  }
  function createSelectedDrawingPopup() {
    if(!document.body||$('#tv-selected-object-popup'))return;
    const popup=document.createElement('div');popup.id='tv-selected-object-popup';popup.className='tv-selected-object-popup';popup.hidden=true;popup.setAttribute('role','toolbar');popup.setAttribute('aria-label','Selected object toolbar');
    popup.innerHTML='<label class="tv-object-color" title="Stroke color"><input type="color" data-selected-color aria-label="Stroke color"></label><div class="tv-object-tool-group" data-drawing-only><select data-selected-width title="Line width" aria-label="Line width"><option value="1">1 px</option><option value="2">2 px</option><option value="3">3 px</option><option value="4">4 px</option><option value="5">5 px</option><option value="6">6 px</option></select><select data-selected-line title="Line style" aria-label="Line style"><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></div><div class="tv-object-fill-wrap"><button type="button" data-fill-toggle title="Fill settings" aria-label="Fill settings"><img src="vendor/chart-icons/rectangle.svg" alt=""></button><div class="tv-object-flyout" data-fill-panel hidden><label>Fill color<input type="color" data-selected-fill-color aria-label="Fill color"></label><label>Opacity<output data-selected-opacity-value>16%</output></label><input type="range" data-selected-opacity min="0" max="100" value="16" aria-label="Fill opacity"></div></div><span class="tv-object-divider" data-drawing-only></span><button type="button" data-selected-settings title="Drawing properties" aria-label="Drawing properties"><img src="vendor/chart-icons/settings.svg" alt=""></button><span class="tv-object-divider"></span><button type="button" data-selected-lock aria-pressed="false" title="Lock selected object" aria-label="Lock selected object"><img src="vendor/chart-icons/lock.svg" alt=""></button><button type="button" data-selected-hide aria-pressed="false" title="Hide selected object" aria-label="Hide selected object"><img src="vendor/chart-icons/eye.svg" alt=""></button><div class="tv-object-more-wrap"><button type="button" data-selected-more aria-expanded="false" title="More object actions" aria-label="More object actions">···</button><div class="tv-object-flyout tv-object-more-menu" data-selected-menu hidden><button type="button" data-selected-duplicate>Duplicate</button><button type="button" data-selected-front data-drawing-only>Bring to front</button><button type="button" data-selected-back data-drawing-only>Send to back</button><button type="button" data-selected-extend-left data-drawing-only>Extend left</button><button type="button" data-selected-extend-right data-drawing-only>Extend right</button><hr><button type="button" data-selected-delete>Delete</button></div></div><div class="tv-object-flyout tv-object-settings-menu" data-zone-settings hidden><strong>Your zone</strong><label>Low<input type="number" step="0.01" data-zone-low></label><label>High<input type="number" step="0.01" data-zone-high></label><button type="button" data-zone-save>Apply prices</button></div></div>';
    popup.addEventListener('pointerdown',ev=>ev.stopPropagation());popup.addEventListener('click',ev=>ev.stopPropagation());
    const selectedDrawing=()=>state.drawings.find(x=>x.id===state.selectedDrawing),selectedZone=()=>((window.tvZoneEdits?.zones)||[]).find(x=>x.id===state.selectedZoneId);
    const styleDrawing=(key,value)=>{const d=selectedDrawing();if(!d)return;if(!popup.dataset.styleUndo){pushUndoSnapshot();popup.dataset.styleUndo='1';}d[key]=value;savePrefs();paintObjectTree();drawOverlays();};
    const persistZone=async(patch,targetId=selectedZone()?.id)=>{const z=(window.tvZoneEdits?.zones||[]).find(x=>x.id===targetId);if(!z)return false;const before=popup.dataset.zonePreviewOriginal?JSON.parse(popup.dataset.zonePreviewOriginal):Object.fromEntries(Object.keys(patch).map(key=>[key,z[key]]));delete popup.dataset.zonePreviewOriginal;Object.assign(z,patch);state.zoneOverlayCache=null;paintObjectTree();drawOverlays();const save=window.tvSaveZoneEdit;if(typeof save!=='function'){Object.assign(z,before);state.zoneOverlayCache=null;paintObjectTree();drawOverlays();return false;}const saved=await save({op:'update',id:z.id,...patch});if(saved===false){Object.assign(z,before);state.zoneOverlayCache=null;paintObjectTree();drawOverlays();return false;}state.zoneOverlayCache=null;paintObjectTree();drawOverlays();return true;};
    const previewZone=(patch)=>{const z=selectedZone();if(!z)return;const before=popup.dataset.zonePreviewOriginal?JSON.parse(popup.dataset.zonePreviewOriginal):{};for(const key of Object.keys(patch))if(!(key in before))before[key]=z[key];popup.dataset.zonePreviewOriginal=JSON.stringify(before);Object.assign(z,patch);state.zoneOverlayCache=null;paintObjectTree();drawOverlays();};
    let zoneSaveTimer=0,pendingZonePatch=null,pendingZoneId=null;
    const flushZoneSave=()=>{if(!pendingZonePatch||!pendingZoneId)return;clearTimeout(zoneSaveTimer);zoneSaveTimer=0;const patch=pendingZonePatch,id=pendingZoneId;pendingZonePatch=null;pendingZoneId=null;persistZone(patch,id);};
    const queueZoneSave=patch=>{const z=selectedZone();if(!z)return;pendingZonePatch={...(pendingZonePatch||{}),...patch};pendingZoneId=z.id;clearTimeout(zoneSaveTimer);zoneSaveTimer=setTimeout(flushZoneSave,180);};
    document.addEventListener('pointerdown',ev=>{if(!state.selectedDrawing&&!state.selectedZoneId)return;if(popup.contains(ev.target)||ev.target.closest?.('[data-drawing-index],.tv-object-row'))return;flushZoneSave();state.selectedDrawing=null;state.selectedDrawingAnchor=null;state.selectedZoneId=null;state.selectedZoneAnchor=null;paintObjectTree();drawOverlays();});
    const finishStyle=()=>{delete popup.dataset.styleUndo;};
    popup.querySelector('[data-selected-color]').addEventListener('input',ev=>{const d=selectedDrawing(),z=selectedZone();if(d)styleDrawing('color',ev.target.value);else if(z){previewZone({color:ev.target.value});queueZoneSave({color:ev.target.value});}});
    popup.querySelector('[data-selected-color]').addEventListener('change',ev=>{const d=selectedDrawing(),z=selectedZone();if(d)styleDrawing('color',ev.target.value);else if(z){previewZone({color:ev.target.value});queueZoneSave({color:ev.target.value});flushZoneSave();}finishStyle();});
    popup.querySelector('[data-selected-fill-color]').addEventListener('input',ev=>{const d=selectedDrawing();if(d)styleDrawing('fillColor',ev.target.value);});
    popup.querySelector('[data-selected-fill-color]').addEventListener('change',finishStyle);
    popup.querySelector('[data-selected-width]').addEventListener('change',ev=>{styleDrawing('width',Number(ev.target.value));finishStyle();});
    popup.querySelector('[data-selected-line]').addEventListener('change',ev=>{styleDrawing('lineStyle',ev.target.value);finishStyle();});
    popup.querySelector('[data-selected-opacity]').addEventListener('input',ev=>{popup.querySelector('[data-selected-opacity-value]').value=`${ev.target.value}%`;const d=selectedDrawing();if(d)styleDrawing('opacity',Number(ev.target.value)/100);else if(selectedZone()){const patch={opacity:Number(ev.target.value)/100};previewZone(patch);queueZoneSave(patch);}});
    popup.querySelector('[data-selected-opacity]').addEventListener('change',ev=>{if(selectedZone()){const patch={opacity:Number(ev.target.value)/100};previewZone(patch);queueZoneSave(patch);flushZoneSave();}finishStyle();});
    popup.querySelector('[data-fill-toggle]').addEventListener('click',()=>{const panel=popup.querySelector('[data-fill-panel]');panel.hidden=!panel.hidden;popup.querySelector('[data-zone-settings]').hidden=true;});
    popup.querySelector('[data-selected-settings]').addEventListener('click',()=>{const d=selectedDrawing(),z=selectedZone();if(d){$('#tv-object-tree').hidden=false;configureDrawing(d);popup.querySelector('[data-selected-menu]').hidden=true;popup.querySelector('[data-selected-more]').setAttribute('aria-expanded','false');}else if(z){const panel=popup.querySelector('[data-zone-settings]');panel.hidden=!panel.hidden;panel.querySelector('[data-zone-low]').value=String(z.low);panel.querySelector('[data-zone-high]').value=String(z.high);popup.querySelector('[data-fill-panel]').hidden=true;}});
    popup.querySelector('[data-zone-save]').addEventListener('click',()=>{const z=selectedZone();if(!z)return;const low=Number(popup.querySelector('[data-zone-low]').value),high=Number(popup.querySelector('[data-zone-high]').value);persistZone({low,high});popup.querySelector('[data-zone-settings]').hidden=true;});
    popup.querySelector('[data-selected-lock]').addEventListener('click',()=>{const d=selectedDrawing(),z=selectedZone();if(d){pushUndoSnapshot();d.locked=!d.locked;savePrefs();paintObjectTree();drawOverlays();}else if(z)persistZone({locked:!z.locked});});
    popup.querySelector('[data-selected-hide]').addEventListener('click',()=>{const d=selectedDrawing(),z=selectedZone();if(d){pushUndoSnapshot();d.hidden=!d.hidden;savePrefs();paintObjectTree();drawOverlays();}else if(z)persistZone({hidden:!z.hidden});});
    const deleteTarget=()=>{const z=selectedZone();if(z){if(window.confirm(`Delete your zone ${Number(z.low).toFixed(2)}–${Number(z.high).toFixed(2)}?`)){window.tvSaveZoneEdit?.({op:'delete',id:z.id}).then(()=>{state.selectedZoneId=null;state.selectedZoneAnchor=null;paintObjectTree();drawOverlays();});}}else removeSelectedDrawing();};
    popup.querySelector('[data-selected-delete]').addEventListener('click',deleteTarget);
    popup.querySelector('[data-selected-duplicate]').addEventListener('click',async()=>{const d=selectedDrawing(),z=selectedZone();if(d){const duplicate=cloneDrawings([d])[0];delete duplicate.id;duplicate.name=duplicate.name?`${duplicate.name} copy`:undefined;saveDrawing(duplicate);}else if(z){const result=await window.tvSaveZoneEdit?.({op:'add',low:z.low,high:z.high,start_time:z.start_time,end_time:z.end_time,...(z.tf?{tf:z.tf}:{}),...(z.side?{side:z.side}:{}),...(z.color?{color:z.color}:{}),...(z.opacity!=null?{opacity:z.opacity}:{})});const copy=(result?.zones||[]).at(-1);if(copy){state.selectedZoneId=copy.id;state.selectedZoneAnchor=null;paintObjectTree();drawOverlays();}}popup.querySelector('[data-selected-menu]').hidden=true;});
    popup.querySelector('[data-selected-front]').addEventListener('click',()=>reorderSelectedDrawing(true));popup.querySelector('[data-selected-back]').addEventListener('click',()=>reorderSelectedDrawing(false));
    popup.querySelector('[data-selected-extend-left]').addEventListener('click',()=>toggleSelectedDrawing('extendLeft'));
    popup.querySelector('[data-selected-extend-right]').addEventListener('click',()=>toggleSelectedDrawing('extendRight'));
    popup.querySelector('[data-selected-more]').addEventListener('click',()=>{const menu=popup.querySelector('[data-selected-menu]');menu.hidden=!menu.hidden;popup.querySelector('[data-selected-more]').setAttribute('aria-expanded',String(!menu.hidden));});
    document.body.appendChild(popup);
  }
  function reorderSelectedDrawing(front){const i=state.drawings.findIndex(d=>d.id===state.selectedDrawing);if(i<0)return;pushUndoSnapshot();const [d]=state.drawings.splice(i,1);state.drawings[front?'push':'unshift'](d);savePrefs();paintObjectTree();drawOverlays();$('#tv-selected-object-popup [data-selected-menu]').hidden=true;}
  function toggleSelectedDrawing(key){const d=state.drawings.find(x=>x.id===state.selectedDrawing);if(!d)return;pushUndoSnapshot();d[key]=!d[key];savePrefs();drawOverlays();$('#tv-selected-object-popup [data-selected-menu]').hidden=true;}
  function configureDrawing(d){if(!d)return;state.selectedDrawing=d.id;state.drawingStyleTarget=d.id;$('#tv-drawing-style').hidden=false;$('#tv-drawing-color').value=CSS.supports('color',d.color||'')?d.color:'#2962ff';$('#tv-drawing-width').value=String(Math.max(1,Math.min(6,Number(d.width)||2)));$('#tv-drawing-opacity').value=String(Math.round((d.opacity??.08)*100));$('#tv-drawing-opacity-value').value=`${$('#tv-drawing-opacity').value}%`;$('#tv-drawing-line-style').value=['solid','dashed','dotted'].includes(d.lineStyle)?d.lineStyle:'solid';$('#tv-position-size-label').hidden=!['longPosition','shortPosition'].includes(d.tool);$('#tv-position-size').value=String(Math.max(.01,Number(d.quantity)||1));paintObjectTree();drawOverlays();}
  function applyDrawingStyle(){const d=state.drawings.find(x=>x.id===state.drawingStyleTarget);if(!d)return;const quantity=Number($('#tv-position-size').value);if(['longPosition','shortPosition'].includes(d.tool)&&(!Number.isFinite(quantity)||quantity<=0))return window.alert('Position size must be greater than zero.');pushUndoSnapshot();d.color=$('#tv-drawing-color').value;d.width=Number($('#tv-drawing-width').value);d.opacity=Number($('#tv-drawing-opacity').value)/100;d.lineStyle=$('#tv-drawing-line-style').value;if(['longPosition','shortPosition'].includes(d.tool))d.quantity=quantity;savePrefs();paintObjectTree();drawOverlays();}
  function timeValue(time) {
    if (typeof time==='number') return time;
    if (time && typeof time==='object') return Math.floor(Date.UTC(time.year,time.month-1,time.day)/1000);
    return null;
  }
  // Keep timestamp-anchored drawings visible when their anchor falls between
  // bars on a coarser timeframe (for example an M1 point on an M5 chart).
  function drawingTimeCoordinate(time) {
    const ts=timeValue(time);if(ts==null||!state.chart||!state.raw.length)return null;
    const scale=state.chart.timeScale(),direct=scale.timeToCoordinate(ts);if(direct!=null)return direct;
    let lo=0,hi=state.raw.length;while(lo<hi){const mid=(lo+hi)>>1;if(state.raw[mid].time<ts)lo=mid+1;else hi=mid;}
    const logical=i=>scale.timeToIndex(state.raw[i].time,true),coord=i=>{const index=logical(i);return index==null?null:scale.logicalToCoordinate(index);};
    if(lo>0&&lo<state.raw.length){const left=lo-1,right=lo,x1=coord(left),x2=coord(right),t1=state.raw[left].time,t2=state.raw[right].time;if(x1!=null&&x2!=null&&t2>t1)return x1+(x2-x1)*(ts-t1)/(t2-t1);}
    if(lo===0||lo===state.raw.length){const i=lo===0?0:state.raw.length-1,j=lo===0?Math.min(1,state.raw.length-1):Math.max(0,state.raw.length-2),x=coord(i),other=coord(j),dt=state.raw[i].time-state.raw[j].time;if(x!=null&&other!=null&&dt!==0)return x+(ts-state.raw[i].time)*(x-other)/dt;}
    return null;
  }
  function pointAtPixel(x,y) {
    const scale=state.chart.timeScale(),direct=timeValue(scale.coordinateToTime(x));let time=direct;
    // The chart engine returns no timestamp in the blank area beyond the last
    // loaded candle. Continue the active interval there so drawings can be
    // placed ahead of live price, like a normal chart's future space.
    if(time==null&&state.raw.length>1){
      const first=state.raw[0],last=state.raw.at(-1),firstX=scale.timeToCoordinate(first.time),lastX=scale.timeToCoordinate(last.time),priorX=scale.timeToCoordinate(state.raw.at(-2).time),nextX=scale.timeToCoordinate(state.raw[1].time),barWidth=(Number.isFinite(lastX)&&Number.isFinite(priorX)?Math.abs(lastX-priorX):0)||(Number.isFinite(nextX)&&Number.isFinite(firstX)?Math.abs(nextX-firstX):0);
      if(barWidth>0&&Number.isFinite(x)&&Number.isFinite(firstX)&&Number.isFinite(lastX)){const anchor=x>lastX?last:x<firstX?first:null;if(anchor){const anchorX=anchor===last?lastX:firstX,bars=Math.round((x-anchorX)/barWidth),projected=anchor.time+bars*(TF_MIN[state.tf]||1)*60;if(Number.isFinite(projected))time=projected;}}
    }
    const price=state.candle.coordinateToPrice(y);
    return time!=null&&price!=null?{time,price:Number(price)}:null;
  }
  function drawingPointerDown(ev) {
    const group=ev.target.closest?.('[data-drawing-index]'); if(!group)return;
    const index=Number(group.dataset.drawingIndex), d=state.drawings[index]; if(!d)return;
    state.selectedZoneId=null;state.selectedZoneAnchor=null;state.selectedDrawing=d.id;state.selectedDrawingAnchor={x:ev.clientX,y:ev.clientY};paintObjectTree();
    if(state.locked||d.locked||state.tool!=='cursor'||d.hidden){drawOverlays();return;}
    ev.preventDefault(); ev.stopPropagation();
    state.dragDrawing={id:d.id,startX:ev.clientX,startY:ev.clientY,partIndex:Number(ev.target.closest?.('[data-point-index]')?.dataset.pointIndex??-1),points:d.points.map(p=>({...p})),before:cloneDrawings(),moved:false};
    $('#tv-chart-overlay').setPointerCapture?.(ev.pointerId);drawOverlays();
  }
  function drawingPointerMove(ev) {
    const drag=state.dragDrawing;if(!drag)return;
    const svg=$('#tv-chart-overlay'),rect=svg.getBoundingClientRect(), dx=ev.clientX-drag.startX,dy=ev.clientY-drag.startY,d=state.drawings.find(x=>x.id===drag.id);if(!d)return;
    if(Math.abs(dx)+Math.abs(dy)>2)drag.moved=true;
    d.points=drag.points.map((p,i)=>{if(drag.partIndex>=0&&drag.partIndex!==i)return p;const x=drawingTimeCoordinate(p.time),y=state.candle.priceToCoordinate(p.price);if(x==null||y==null)return p;const q=pointAtPixel(x+dx,y+dy)||p;if(state.magnet){const nearest=state.raw.reduce((best,r)=>Math.abs(r.time-q.time)<Math.abs(best.time-q.time)?r:best,state.raw[0]);if(nearest){q.time=nearest.time;const snapped=[nearest.open,nearest.high,nearest.low,nearest.close].map(price=>({price,distance:Math.abs(state.candle.priceToCoordinate(price)-(y+dy))})).sort((a,b)=>a.distance-b.distance)[0];if(state.magnet===2||snapped.distance<=12)q.price=snapped.price;}}return q;});
    drawDrawingPreview();
  }
  function drawingPointerUp(){if(!state.dragDrawing)return;if(state.dragDrawing.moved){pushUndoSnapshot(state.dragDrawing.before);savePrefs();}state.dragDrawing=null;drawOverlays();}
  function removeSelectedDrawing(){const i=state.drawings.findIndex(d=>d.id===state.selectedDrawing);if(i<0)return;pushUndoSnapshot();state.drawings.splice(i,1);state.selectedDrawing=null;state.selectedZoneId=null;state.selectedZoneAnchor=null;savePrefs();paintObjectTree();drawOverlays();}

  function cloneDrawings(rows=state.drawings){return JSON.parse(JSON.stringify(rows));}
  function pushUndoSnapshot(snapshot=state.drawings){state.undoStack ||= [];state.undoStack.push(cloneDrawings(snapshot));if(state.undoStack.length>100)state.undoStack.shift();state.redoStack=[];}
  function saveDrawing(d) { pushUndoSnapshot();d.id ||= `drawing-${Date.now()}-${Math.random().toString(36).slice(2,7)}`; state.drawings.push(d); state.selectedZoneId=null;state.selectedZoneAnchor=null;state.selectedDrawing = d.id; state.pending = null;state.pathPreview=null; savePrefs(); paintObjectTree(); drawOverlays(); }
  function pointFromParam(param) {
    if (!param?.point || !state.candle) return null;
    const time = param.time || state.chart.timeScale().coordinateToTime(param.point.x), price = state.candle.coordinateToPrice(param.point.y);
    if (time == null || price == null) return null;
    return { time: typeof time === 'number' ? time : timeFrom(`${time.year}-${String(time.month).padStart(2,'0')}-${String(time.day).padStart(2,'0')}T00:00:00Z`), price: Number(price) };
  }
  function chartClick(param) {
    const p = pointFromParam(param); if (!p) return;
    const bar = state.raw.find(x => x.time === p.time);
    if (state.magnet && bar) {const snapped=[bar.open,bar.high,bar.low,bar.close].map(price=>({price,distance:Math.abs(state.candle.priceToCoordinate(price)-param.point.y)})).sort((a,b)=>a.distance-b.distance)[0];if(state.magnet===2||snapped.distance<=12)p.price=snapped.price;}
    // Lock drawings should prevent edits to existing objects, not block the
    // creation of new drawings with an explicitly selected drawing tool.
    if (state.tool === 'cursor') return;
    if (['hline','hray','crossline','vline','fibtime'].includes(state.tool)) { saveDrawing({ tool: state.tool, points: [p], color: '#2962ff' }); return; }
    if (state.tool === 'text'||state.tool==='callout') { const rect=$('#tv-main-chart').getBoundingClientRect();beginTextEditor(p,rect.left+param.point.x,rect.top+param.point.y,state.tool);return; }
    if (!state.pending) { state.pending = [p]; drawOverlays(); return; }
    saveDrawing({ tool: state.tool, points: [state.pending[0], p], color: '#2962ff' });
    if (!state.keepDrawing) setTool('cursor');
  }
  function pointFromPointer(ev) {
    const svg=$('#tv-chart-overlay'),rect=svg.getBoundingClientRect(),p=pointAtPixel(ev.clientX-rect.left,ev.clientY-rect.top);
    if(!p)return null;
    if(state.magnet){const bar=state.raw.reduce((best,r)=>Math.abs(r.time-p.time)<Math.abs(best.time-p.time)?r:best,state.raw[0]);if(bar){const snapped=[bar.open,bar.high,bar.low,bar.close].map(price=>({price,distance:Math.abs(state.candle.priceToCoordinate(price)-(ev.clientY-rect.top))})).sort((a,b)=>a.distance-b.distance)[0];if(state.magnet===2||snapped.distance<=12)p.price=snapped.price;}}
    return p;
  }
  function drawingToolPointerDown(ev) {
    // Paths are click-to-add-point tools, so leave their pointer sequence
    // uncaptured and commit each point from the SVG click event instead.
    if(state.tool==='path'||state.tool==='cursor'||!state.chart)return;
    if(state.tool==='eraser'){const node=ev.target.closest?.('[data-drawing-index]');if(node){ev.preventDefault();ev.stopPropagation();const d=state.drawings[Number(node.dataset.drawingIndex)];if(d){pushUndoSnapshot();state.drawings=state.drawings.filter(x=>x.id!==d.id);state.selectedDrawing=null;savePrefs();paintObjectTree();drawOverlays();}}return;}
    const p=pointFromPointer(ev);if(!p)return;
    ev.preventDefault();ev.stopPropagation();
    const svgRect=$('#tv-chart-overlay').getBoundingClientRect();state.drawCursor={x:ev.clientX-svgRect.left,y:ev.clientY-svgRect.top};
    state.drawGesture={pointerId:ev.pointerId,tool:state.tool,start:p,prior:state.pending?.length?state.pending.slice():null,startX:ev.clientX,startY:ev.clientY,moved:false};
    state.pathPreview=null;
    state.pending=[p];ev.currentTarget.setPointerCapture?.(ev.pointerId);
  }
  function drawingToolPointerMove(ev) {
    const g=state.drawGesture;
    if(!g||g.pointerId!==ev.pointerId){const svgRect=$('#tv-chart-overlay').getBoundingClientRect(),x=ev.clientX-svgRect.left,y=ev.clientY-svgRect.top,p=pointAtPixel(x,y);state.drawCursor=p?{x,y}:null;if(state.tool==='path'&&state.pending?.length){if(p){state.pathPreview=p;drawDrawingPreview();}}else drawDrawingPreview();return;}
    const p=pointFromPointer(ev);if(!p)return;
    const svgRect=$('#tv-chart-overlay').getBoundingClientRect();state.drawCursor={x:ev.clientX-svgRect.left,y:ev.clientY-svgRect.top};
    if(Math.abs(ev.clientX-g.startX)+Math.abs(ev.clientY-g.startY)>3)g.moved=true;
    if(g.tool==='path'){state.pathPreview=p;drawDrawingPreview();return;}
    if(g.tool==='rect'||g.tool==='zone'){state.pending=[g.start,p];drawDrawingPreview();return;}
    if(g.tool==='brush'&&g.moved){g.samples ||= [g.start];const last=g.samples.at(-1);if(!last||Math.abs(ev.clientX-(g.lastX??g.startX))+Math.abs(ev.clientY-(g.lastY??g.startY))>2)g.samples.push(p);g.lastX=ev.clientX;g.lastY=ev.clientY;state.pending=g.samples;drawDrawingPreview();return;}
    if(g.moved){state.pending=g.prior?.length?[...g.prior,p]:[g.start,p];drawDrawingPreview();}
  }
  function finishDrawingTool(tool) {if(!state.keepDrawing)setTool('cursor');else{state.pending=null;drawOverlays();}}
  function cancelTextEditor(){const editor=state.textEditor;if(!editor)return;state.textEditor=null;editor.remove();}
  function beginTextEditor(point,x,y,tool='text'){
    cancelTextEditor();
    const input=document.createElement('input');input.type='text';input.className='tv-text-editor';input.placeholder='Add text';input.setAttribute('aria-label','Chart text note');
    Object.assign(input.style,{position:'fixed',left:`${Math.max(4,Math.min(x+8,window.innerWidth-220))}px`,top:`${Math.max(4,Math.min(y+8,window.innerHeight-44))}px`,zIndex:'10000',width:'200px',padding:'7px 9px',border:'1px solid #2962ff',borderRadius:'4px',background:'#fff',color:'#172033',font:'12px Inter, sans-serif',boxShadow:'0 2px 8px rgba(0,0,0,.18)'});
    const finish=save=>{const text=input.value.trim();cancelTextEditor();if(save&&text)saveDrawing({tool,text,points:[point],color:'#2962ff'});finishDrawingTool(tool);};
    input.addEventListener('pointerdown',ev=>ev.stopPropagation());
    input.addEventListener('keydown',ev=>{ev.stopPropagation();if(ev.key==='Enter'){ev.preventDefault();finish(true);}else if(ev.key==='Escape'){ev.preventDefault();finish(false);}});
    document.body.appendChild(input);state.textEditor=input;input.focus();
  }
  function drawingToolPointerUp(ev) {
    const g=state.drawGesture;if(!g||g.pointerId!==ev.pointerId)return;
    ev.preventDefault();ev.stopPropagation();state.drawGesture=null;
    const p=pointFromPointer(ev)||g.start,tool=g.tool;state.selectedDrawingAnchor={x:ev.clientX,y:ev.clientY};
    state.pathPreview=null;
    if(tool==='zone'){
      state.pending=null;
      if(g.moved){const low=Math.round(Math.min(g.start.price,p.price)*100)/100,high=Math.round(Math.max(g.start.price,p.price)*100)/100;
        // The box spans exactly the dragged width; a purely vertical drag gets 20 bars so it stays visible.
        const t0=Math.min(g.start.time,p.time),t1=Math.max(g.start.time,p.time),bar=60*(TF_MIN[state.tf]||1),t1Final=t1-t0>=bar?t1:t0+20*bar;
        if(high-low>=0.05){const startTime=new Date(t0*1000).toISOString(),endTime=new Date(t1Final*1000).toISOString();Promise.resolve(window.tvSaveZoneEdit?.({op:'add',low,high,start_time:startTime,end_time:endTime})).then(result=>{const zone=(result?.zones||[]).at(-1);if(zone)state.selectedZoneId=zone.id;paintObjectTree();drawOverlays();});}
      }
      finishDrawingTool(tool);drawOverlays();return;
    }
    if(['hline','hray','vline','crossline','fibtime'].includes(tool)){saveDrawing({tool,points:[g.start],color:'#2962ff'});finishDrawingTool(tool);return;}
    if(tool==='text'||tool==='callout'){beginTextEditor(g.start,ev.clientX,ev.clientY,tool);return;}
    if(tool==='brush'&&g.moved){const points=g.samples||[g.start,p];if(points.length>1)saveDrawing({tool,points,color:'#2962ff',width:3});finishDrawingTool(tool);return;}
    if(tool==='path'){const points=g.prior||[];points.push(p);if(points.length>1&&Math.abs(ev.detail||0)>1){saveDrawing({tool,points,color:'#2962ff'});state.pathDoubleClickAt=Date.now();finishDrawingTool(tool);}else{state.pending=points;drawOverlays();}return;}
    if(tool==='rect'&&!g.moved){state.pending=null;drawOverlays();return;}
    if(tool==='icon'){const marker=window.prompt('Marker (one character or emoji)','★');if(marker!==null)saveDrawing({tool,text:marker.slice(0,4)||'★',points:[g.start],color:'#2962ff'});finishDrawingTool(tool);return;}
    const required=({parallel:3,pitchfork:3,fibext:3,fibChannel:3,projection:3,longPosition:3,shortPosition:3,trianglePattern:3,abcd:4,headShoulders:5,elliott:6})[tool]||2,prior=Array.isArray(g.prior)?g.prior:[];
    let points;if(g.moved)points=prior.length?[...prior,p]:[g.start,p];else points=[...prior,p];
    if(points.length<required){state.pending=points;drawOverlays();return;}
    saveDrawing({tool,points:points.slice(0,required),color:'#2962ff'});finishDrawingTool(tool);
  }
  function drawingToolPointerCancel(ev) {const g=state.drawGesture;if(!g||g.pointerId!==ev.pointerId)return;ev.preventDefault();ev.stopPropagation();state.drawGesture=null;state.pending=null;state.pathPreview=null;drawOverlays();}
  function drawingPathClick(ev){
    if(state.tool!=='path'||!state.chart||ev.detail>1)return;
    const p=pointFromPointer(ev);if(!p)return;
    ev.preventDefault();ev.stopPropagation();
    state.pending=[...(state.pending||[]),p];state.pathPreview=p;drawOverlays();
  }
  function finishPendingPath(){if(state.tool==='path'&&state.pending?.length>1){saveDrawing({tool:'path',points:state.pending.slice(),color:'#2962ff'});return true;}return false;}
  function setTool(tool) {
    if(tool!==state.tool)finishPendingPath();
    if(state.textEditor&&tool!=='text')cancelTextEditor();
    state.tool = tool; state.pending = null; state.drawGesture=null;state.drawCursor=null;state.pathPreview=null;
    $$('[data-tv-tool]').forEach(b => b.classList.toggle('active', b.dataset.tvTool === tool));
    $$('[data-tool-menu]').forEach(m=>{const active=m.querySelector(`[data-tv-tool="${tool}"]`);const group=m.closest('.tv-tool-group')?.querySelector('[data-tv-group]');group?.classList.toggle('active',!!active);m.hidden=true;});
    $$('[data-tv-group]').forEach(b=>b.setAttribute('aria-expanded','false'));
    const host = $('#tv-main-chart'),svg=$('#tv-chart-overlay'); if(host){host.classList.toggle('tv-pan-ready',tool==='cursor');host.classList.remove('tv-panning');} if(svg)svg.style.pointerEvents=tool==='cursor'?'none':'auto'; drawOverlays();
  }
  function openTypeMenu() {
    const menu = $('#tv-chart-type-menu'); menu.hidden = !menu.hidden;
    if (!menu.hidden) { menu.innerHTML = TYPES.map(x => `<button type="button" data-tv-type="${esc(x)}" class="${state.type === x ? 'active' : ''}">${esc(x)}</button>`).join(''); placePopover($('#tv-chart-type-button'),menu); }
  }
  function placePopover(button,menu){const r=button.getBoundingClientRect();menu.style.position='fixed';menu.style.top=`${r.bottom+4}px`;menu.style.left=`${Math.max(6,Math.min(r.left,window.innerWidth-220))}px`;menu.style.zIndex='100';}
  function showStudies() {
    const list = $('#tv-indicator-list'); list.innerHTML = STUDIES.map(([name, kind]) => `<button type="button" data-study="${esc(name)}"><span>${esc(name)}</span><small>${kind === 'pane' ? 'Oscillator' : 'Overlay'}</small><b>${state.studies.some(x => x.name === name) ? '✓' : '+'}</b></button>`).join('');
    $$('#tv-indicator-list [data-study]').forEach(b => b.addEventListener('click', () => addStudy(b.dataset.study)));
  }
  function rangeToBars(name) { return ({ '1D': 1, '5D': 5, '1M': 30, '3M': 90, '6M': 180, YTD: 300, '1Y': 365, '5Y': 1825, ALL: 100000 })[name] || 1; }
  function setRange(name) {
    if (!state.raw.length || !state.chart) return;
    const bars = Math.max(10, Math.min(state.raw.length, Math.round(rangeToBars(name) * 1440 / TF_MIN[state.tf])));
    state.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, state.raw.length - bars), to: state.raw.length + 35 });
    state.panes.forEach(p => p.chart.timeScale().setVisibleLogicalRange(state.chart.timeScale().getVisibleLogicalRange()));
    $$('[data-tv-range]').forEach(b => b.classList.toggle('active', b.dataset.tvRange === name));
  }
  function switchTf(tf) {
    if (!TF_MIN[tf] || tf === state.tf) return;
    finishPendingPath();state.tf = tf; chartView.tf = tf; chartView.hours = 24; state.pending = null;
    $$('[data-tv-tf]').forEach(b => b.classList.toggle('active', b.dataset.tvTf === tf));
    savePrefs(); renderMain(window.tvData, true);
    const countdown = $('#chart-countdown'); if (countdown) countdown.textContent = `${TF_LABEL[tf]} · live candle`;
  }
  function updateQuote(bid) {
    const price = Number(bid); if (!Number.isFinite(price) || !state.chart || !state.raw.length) return;
    if(state.lastQuote===price)return;
    state.lastQuote=price;
    evaluateAlerts(price);if(state.sidePanel==='watchlist')renderSidePanel();
    const last = state.raw[state.raw.length - 1];
    if (last.forming) {
      last.close = price; last.high = Math.max(last.high, price); last.low = Math.min(last.low, price);
      let next = last;
      if (state.type === 'Heikin Ashi') next = heikinAshi(state.raw).at(-1);
      if (state.type === 'Line' || state.type === 'Area' || state.type === 'Baseline') state.candle.update({ time: last.time, value: price });
      else state.candle.update(next);
      showOhlc(last);
    }
    applyQuoteLine(price);
    drawOverlays();
  }
  function applyTheme() {
    if (!state.chart) return;
    const range = state.chart.timeScale().getVisibleLogicalRange();
    state.chart.applyOptions(makeChartOptions($('#tv-main-chart'), $('#tv-main-chart').clientHeight));
    state.panes.forEach(p => p.chart.applyOptions(makeChartOptions(p.wrap.querySelector('.tv-pane-chart'), p.wrap.querySelector('.tv-pane-chart').clientHeight)));
    if (range) state.chart.timeScale().setVisibleLogicalRange(range);
    renderMain(window.tvData); drawOverlays();
  }
  function setChartType(type) { state.type = type; $('#tv-chart-type-menu').hidden = true; savePrefs(); renderMain(window.tvData, true); }
  function rebindInstrument() {
    for (const study of state.studies) for (const series of study.series || []) { try { state.chart?.removeSeries(series); } catch (_) {} }
    for (const pane of state.panes) pane.chart.remove(); state.panes = []; $('#tv-indicator-panes')?.replaceChildren();
    loadPrefs(); state.dataKey = ''; state.studySignature = ''; state.focusedTrade=null;state.focusedTradeId=null;renderMain(window.tvData, true); paintStudyLegend();paintLayoutOptions();
  }

  function init() {
    if (state.chart || !window.LightweightCharts || !$('#tv-main-chart')) return;
    loadPrefs(); createSelectedDrawingPopup(); chartView.tf = state.tf;
    const host = $('#tv-main-chart'); state.chart = LightweightCharts.createChart(host, makeChartOptions(host, 460));
    host.classList.toggle('tv-pan-ready',state.tool==='cursor');
    host.addEventListener('pointerdown',zoneEditPointerDown,true);
    host.addEventListener('pointermove',zoneEditPointerMove,true);
    host.addEventListener('pointerup',zoneEditPointerUp,true);
    host.addEventListener('pointercancel',zoneEditPointerUp,true);
    host.addEventListener('dblclick',zoneEditDoubleClick,true);
    host.addEventListener('pointerdown',ev=>{if(state.tool==='cursor'&&ev.button===0&&!state.zoneDrag)host.classList.add('tv-panning');});
    window.addEventListener('pointerup',()=>host.classList.remove('tv-panning'));
    window.addEventListener('pointercancel',()=>host.classList.remove('tv-panning'));
    state.chart.subscribeCrosshairMove(param => {
      const bar = param?.seriesData?.get(state.candle); if (bar) { if (bar.open != null) showOhlc(bar); else showLineValue(bar); }
      else if (state.raw.length) showOhlc(state.raw[state.raw.length - 1]);
    });
    state.chart.subscribeClick(chartClick);
    state.chart.timeScale().subscribeVisibleLogicalRangeChange(() => drawOverlays());
    state.chart.priceScale('right').subscribeSizeChange?.(() => drawOverlays());
    const resizeChart = () => {
      if (!state.chart) return;
      const workspace = $('.tv-chart-workspace');
      const fullscreen = document.fullscreenElement === workspace || workspace.classList.contains('is-fullscreen');
      host.style.height = fullscreen ? 'auto' : (window.matchMedia('(max-width:700px)').matches ? '420px' : '520px');
      state.chart.applyOptions({ width: host.clientWidth, height: host.clientHeight });
      state.panes.forEach(p => p.chart.applyOptions({ width: p.wrap.querySelector('.tv-pane-chart').clientWidth, height: p.wrap.querySelector('.tv-pane-chart').clientHeight }));
      drawOverlays();
    };
    const ro = new ResizeObserver(resizeChart);
    ro.observe(host); ro.observe($('.tv-chart-workspace')); state.resize = ro;
    document.addEventListener('fullscreenchange', resizeChart);
    $$('[data-tv-tf]').forEach(b => b.addEventListener('click', () => switchTf(b.dataset.tvTf)));
    $$('[data-tv-tool]').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tvTool)));
    $$('[data-tv-group]').forEach(b=>b.addEventListener('click',ev=>{ev.stopPropagation();const menu=$(`[data-tool-menu="${b.dataset.tvGroup}"]`),open=menu.hidden;$$('[data-tool-menu]').forEach(m=>m.hidden=true);$$('[data-tv-group]').forEach(x=>x.setAttribute('aria-expanded','false'));if(open){const r=b.getBoundingClientRect();menu.hidden=false;menu.style.position='fixed';menu.style.left=`${Math.max(6,Math.min(r.right+4,window.innerWidth-234))}px`;const mh=menu.getBoundingClientRect().height;menu.style.top=`${Math.max(6,Math.min(r.top,window.innerHeight-mh-6))}px`;}b.setAttribute('aria-expanded',String(open));}));
    document.addEventListener('pointerdown',ev=>{if(!ev.target.closest('.tv-tool-group')){$$('[data-tool-menu]').forEach(m=>m.hidden=true);$$('[data-tv-group]').forEach(x=>x.setAttribute('aria-expanded','false'));}});
    $('#tv-chart-type-button').addEventListener('click', openTypeMenu);
    $('#tv-chart-type-menu').addEventListener('click', ev => { const b = ev.target.closest('[data-tv-type]'); if (b) setChartType(b.dataset.tvType); });
    $('#tv-indicators-button').addEventListener('click', () => { showStudies(); $('#tv-indicator-menu').hidden = false; $('#tv-indicator-search').focus(); });
    $('#tv-indicator-close').addEventListener('click', () => { $('#tv-indicator-menu').hidden = true; });
    $('#tv-indicator-search').addEventListener('input', ev => { const q = ev.target.value.toLowerCase(); $$('#tv-indicator-list [data-study]').forEach(b => { b.hidden = !b.textContent.toLowerCase().includes(q); }); });
    $('#tv-main-chart').addEventListener('dblclick', () => { state.chart.timeScale().fitContent(); state.chart.priceScale('right').applyOptions({ autoScale: true }); });
    $('#tv-undo').addEventListener('click', () => { const prev=state.undoStack?.pop(); if(prev){state.redoStack.push(cloneDrawings());state.drawings=prev;state.selectedDrawing=null;savePrefs();paintObjectTree();drawOverlays();} });
    $('#tv-redo').addEventListener('click', () => { if (state.redoStack.length) { state.undoStack ||= [];state.undoStack.push(cloneDrawings());state.drawings=state.redoStack.pop();state.selectedDrawing=null;savePrefs();paintObjectTree();drawOverlays();} });
    $('#tv-fullscreen').addEventListener('click', ev => { const el = $('.tv-chart-workspace'), active=el.classList.toggle('is-fullscreen'); document.body.classList.toggle('chart-fullscreen-active',active); ev.currentTarget.setAttribute('aria-pressed',String(active)); ev.currentTarget.title=active?'Exit full screen':'Full screen'; resizeChart(); });
    paintLayoutOptions();
    $('#tv-layout-save')?.addEventListener('click',saveLayout);$('#tv-layout-load')?.addEventListener('click',loadLayout);$('#tv-layout-delete')?.addEventListener('click',deleteLayout);
    $('#tv-layout-name')?.addEventListener('keydown',ev=>{if(ev.key==='Enter'){ev.preventDefault();saveLayout();}});
    $('#tv-settings').addEventListener('click', () => { $('#tv-settings-menu').hidden = !$('#tv-settings-menu').hidden;if(!$('#tv-settings-menu').hidden)paintLayoutOptions(); });
    $('#tv-scale-mode').addEventListener('change', ev => { state.chart.priceScale('right').applyOptions({ mode: Number(ev.target.value) }); });
    $('#tv-grid-visible').addEventListener('change', ev => { const color = ev.target.checked ? themeOptions().grid : 'rgba(0,0,0,0)'; state.chart.applyOptions({ grid: { vertLines: { color }, horzLines: { color } } }); });
    $('#tv-crosshair-visible').addEventListener('change', ev => { state.chart.applyOptions({ crosshair: { mode: ev.target.checked ? LightweightCharts.CrosshairMode.Normal : LightweightCharts.CrosshairMode.Hidden } }); });
    $('#tv-overlays-button').addEventListener('click', () => { const menu=$('#tv-overlays-menu');menu.hidden=!menu.hidden;if(!menu.hidden)placePopover($('#tv-overlays-button'),menu); });
    [['tv-show-zones','showZones'],['tv-show-manual-zones','showManualZones'],['tv-show-important-zones','showImportantZones'],['tv-show-obfvg','showObFvg'],['tv-show-liquidity','showLiquidity'],['tv-show-trade-markers','showTradeMarkers'],['tv-show-open-trades','showOpenTrades']].forEach(([id,key])=>{const input=$(`#${id}`);input.checked=state[key];input.addEventListener('change',ev=>{state[key]=ev.target.checked;savePrefs();if(key==='showZones'){state.candle.applyOptions({autoscaleInfoProvider:autoscaleWithStructure});state.chart.priceScale('right').applyOptions({autoScale:true});}if(key==='showTradeMarkers')drawTradeMarkers(window.tvData);else drawOverlays();});});
    $('#chart-reset').addEventListener('click', () => { state.chart.timeScale().fitContent(); state.chart.priceScale('right').applyOptions({ autoScale: true, mode: LightweightCharts.PriceScaleMode.Normal }); });
    $$('[data-tv-range]').forEach(b => b.addEventListener('click', () => setRange(b.dataset.tvRange)));
    const drawingSvg=$('#tv-chart-overlay'); drawingSvg.style.pointerEvents=state.tool==='cursor'?'none':'auto'; drawingSvg.addEventListener('pointerdown',drawingToolPointerDown,true); drawingSvg.addEventListener('pointermove',drawingToolPointerMove,true); drawingSvg.addEventListener('pointerup',drawingToolPointerUp,true); drawingSvg.addEventListener('pointercancel',drawingToolPointerCancel,true); drawingSvg.addEventListener('pointerleave',()=>{if(!state.drawGesture){state.drawCursor=null;drawDrawingPreview();}}); drawingSvg.addEventListener('click',drawingPathClick,true); drawingSvg.addEventListener('pointerdown',drawingPointerDown); drawingSvg.addEventListener('pointermove',drawingPointerMove); drawingSvg.addEventListener('pointerup',drawingPointerUp); drawingSvg.addEventListener('pointercancel',drawingPointerUp);
    drawingSvg.addEventListener('dblclick',ev=>{if(state.pathDoubleClickAt&&Date.now()-state.pathDoubleClickAt<500){state.pathDoubleClickAt=0;return;}if(state.tool==='path'&&state.pending?.length>1){ev.preventDefault();saveDrawing({tool:'path',points:state.pending,color:'#2962ff'});finishDrawingTool('path');return;}const g=ev.target.closest?.('[data-drawing-index]');if(!g)return;const d=state.drawings[Number(g.dataset.drawingIndex)];if(!d)return;const text=window.prompt('Drawing label',d.text||d.name||'');if(text!==null){pushUndoSnapshot();if(['text','callout'].includes(d.tool))d.text=text;else d.name=text;const color=window.prompt('Drawing color (CSS color)',d.color||'#2962ff');if(color)d.color=color;savePrefs();paintObjectTree();drawOverlays();}});
    $('#tv-keep-drawing')?.addEventListener('click',ev=>{state.keepDrawing=!state.keepDrawing;ev.currentTarget.classList.toggle('active',state.keepDrawing);savePrefs();});
    $('#tv-magnet').addEventListener('click', ev => { state.magnet = (state.magnet+1)%3;ev.currentTarget.classList.toggle('active',!!state.magnet);ev.currentTarget.title=`Magnet: ${['Off','Weak','Strong'][state.magnet]}`;savePrefs(); });
    $('#tv-lock-drawings').addEventListener('click', ev => { state.locked = !state.locked; ev.currentTarget.classList.toggle('active', state.locked); });
    $('#tv-hide-drawings').addEventListener('click', ev => { state.hidden = !state.hidden; ev.currentTarget.classList.toggle('active', state.hidden); drawOverlays(); });
    $('#tv-object-tree-button')?.addEventListener('click',()=>{const panel=$('#tv-object-tree');$('#tv-side-panel').hidden=true;state.sidePanel=null;panel.hidden=!panel.hidden;paintObjectTree();});
    $('#tv-object-tree [data-object-close]')?.addEventListener('click',()=>{$('#tv-object-tree').hidden=true;});
    $('#tv-drawing-style-save')?.addEventListener('click',applyDrawingStyle);
    $('#tv-drawing-opacity')?.addEventListener('input',ev=>{$('#tv-drawing-opacity-value').value=`${ev.target.value}%`;});
    [['tv-watchlist-button','watchlist'],['tv-alerts-button','alerts']].forEach(([id,name])=>$(`#${id}`)?.addEventListener('click',()=>showSidePanel(name)));
    $('#chart-trade-count')?.addEventListener('click',()=>showSidePanel('trades'));
    $('#tv-remove-drawings').addEventListener('click', () => { if (confirm(`Remove all ${state.drawings.length} drawings?`)) { pushUndoSnapshot();state.drawings = []; state.selectedDrawing=null;state.drawingStyleTarget=null;$('#tv-drawing-style').hidden=true;savePrefs();paintObjectTree();drawOverlays(); } });
    document.addEventListener('keydown', ev => { if (/input|textarea|select/i.test(document.activeElement?.tagName||'')) return; if ((ev.ctrlKey||ev.metaKey)&&ev.key.toLowerCase()==='z') { ev.preventDefault();$('#tv-undo').click();return;} if ((ev.ctrlKey||ev.metaKey)&&ev.key.toLowerCase()==='y') { ev.preventDefault();$('#tv-redo').click();return;} if (ev.key==='Delete'||ev.key==='Backspace') { removeSelectedDrawing();return;} if (ev.key === 'Escape') { const workspace=$('.tv-chart-workspace'); if(workspace?.classList.contains('is-fullscreen')){$('#tv-fullscreen').click();return;} $('#tv-indicator-menu').hidden = true; $('#tv-chart-type-menu').hidden = true; $('#tv-overlays-menu').hidden = true; $('#tv-settings-menu').hidden = true; state.selectedDrawing=null;paintObjectTree();setTool('cursor'); } if (ev.key.toLowerCase() === 'f') $('#tv-fullscreen').click(); });
    document.addEventListener('click',ev=>{if(ev.target.closest?.('.tv-menu-wrap'))return;$('#tv-chart-type-menu').hidden=true;$('#tv-overlays-menu').hidden=true;});
    state.magnet && $('#tv-magnet').classList.add('active');$('#tv-magnet').title=`Magnet: ${['Off','Weak','Strong'][state.magnet]}`;state.keepDrawing&&$('#tv-keep-drawing')?.classList.add('active');paintObjectTree();
    new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    $$('[data-tv-tf]').forEach(b => b.classList.toggle('active', b.dataset.tvTf === state.tf));
    renderMain(window.tvData, true);
  }
  window.tvChartInit = init;
  window.tvChartRender = data => { window.tvData = data; if (!state.chart) init(); if (state.chart && data) renderMain(data); return !!state.chart; };
  window.tvChartRebindInstrument = rebindInstrument;
  window.tvChartUpdateQuote = updateQuote;
  window.tvChartUpdateTrades = () => { drawTradeMarkers(window.tvData); drawOverlays(); };
  window.tvChartUpdateOverlays = drawOverlays;
})();
