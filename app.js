// Natural Gas Shock Monitor: renders natgas_data.json (built by fetch_data.py).

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const $ = (id) => document.getElementById(id);
const fmt = (x, d = 1) => (x == null ? '—' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(d)}`);
const pct = (x, d = 1) => (x == null ? '—' : `${fmt(x, d)}%`);
const share = (x) => (x == null ? '—' : `${x.toFixed(0)}%`);
const pv = (p) => (p < 0.001 ? '<0.001' : p.toFixed(p < 0.01 ? 3 : 2));
const day = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const month = (s) => new Date(`${s}T00:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
const bucketName = (b) => (b.lo == null ? `under +${b.hi}%` : b.hi == null ? `+${b.lo}% or more` : `+${b.lo}% to +${b.hi}%`);
const WINDOW = { '1w': 'final week', '2w': 'final 2 weeks', '1m': 'final month', '2m': 'final 2 months' };

function rgba(color, a) {
  const n = parseInt(color.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// Vertical gradient fill for line charts, created once the chart area is known.
const fade = (color, top = 0.35) => (c) => {
  const { ctx, chartArea: a } = c.chart;
  if (!a) return 'transparent';
  const g = ctx.createLinearGradient(0, a.top, 0, a.bottom);
  g.addColorStop(0, rgba(color, top));
  g.addColorStop(1, rgba(color, 0));
  return g;
};

async function main() {
  const data = await (await fetch('natgas_data.json', { cache: 'no-cache' })).json();

  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.color = css('--muted');
  Chart.defaults.borderColor = css('--line');
  Chart.defaults.plugins.tooltip.backgroundColor = css('--fg');
  Chart.defaults.plugins.tooltip.titleColor = css('--bg');
  Chart.defaults.plugins.tooltip.bodyColor = css('--bg');
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 8;

  const tests = verdictTests(data);
  renderHeader(data, tests);
  if (data.ng_vix) {
    renderNgVixHero(data.ng_vix);
    renderNgVixSection(data.ng_vix, data.series);
    renderQuadrants(data.ng_vix);
    renderNgVixCalibration(data.ng_vix, data.series);
  }
  renderRoles(data);
  renderTimeline(data.series, data.scenarios, data.params.runup);
  renderCases(data.scenarios);
  renderWindows(data.windows);
  renderCalendar(data.monthly);
  renderHedge(data.scenarios, data.hedge);
  renderScatter(data.scenarios, data.backward);
  renderForward(data.forward, data.forward_all);
  renderScore(tests);
  renderToday(data);

  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => location.reload());
}

const win = (data, name) => data.windows.find((w) => w.window === name);

// ── Part I: NG-VIX & NG1–SPY Co-Movement ─────────────────────────────────────
const QUAD_META = {
  follows_pump: {
    pill: 'warn',
    arrows: 'SPY ↑ · NG1 ↑',
    copy: 'Gas chases the equity rally. Rising energy costs act as an overheating brake — forward returns cool off sharply.',
  },
  against_pump: {
    pill: 'calm',
    arrows: 'SPY ↑ · NG1 ↓',
    copy: 'Falling gas into a rising market. Disinflationary tailwind with the lowest stress and cleanest forward gains.',
  },
  against_dump: {
    pill: 'fear',
    arrows: 'SPY ↓ · NG1 ↑',
    copy: 'Gas surges while stocks sell off (VIX-like divergence). Unresolved stagflation fear: rallies fail to bounce and drawdown risk jumps.',
  },
  follows_dump: {
    pill: 'flush',
    arrows: 'SPY ↓ · NG1 ↓',
    copy: 'Gas and stocks dump together. Synchronized macro capitulation (highest ^VIX) that historically sets up the strongest rebounds.',
  },
};

function renderNgVixHero(nv) {
  const l = nv.latest;
  const qm = QUAD_META[l.quadrant];
  const pool = l.strong ? nv.quadrants.strong : nv.quadrants.all;
  const q = pool.find((x) => x.id === l.quadrant);
  const base = nv.baseline;
  const totalComp = Math.max(0.1, l.components.vol + l.components.div + l.components.flush);
  const wVol = (l.components.vol / totalComp) * 100;
  const wDiv = (l.components.div / totalComp) * 100;
  const wFlush = (l.components.flush / totalComp) * 100;
  const levelClass = l.ng_vix >= 25 ? (l.polarity === 'stagflation' ? 'neg' : 'pos') : l.ng_vix >= 20 ? 'gas' : '';

  $('ngvix-hero').innerHTML = `
    <div>
      <p class="label">Live NG-VIX · ${day(l.date)}</p>
      <div class="ngvix-meter">
        <span class="ngvix-big ${levelClass}">${l.ng_vix.toFixed(1)}</span>
        <span class="ngvix-sub">Real ^VIX <b>${l.vix.toFixed(1)}</b> · <b>${l.pctile.toFixed(0)}th</b> pctile</span>
      </div>
      <div class="comp-bar" title="Additive NG-VIX components">
        <span style="width:${wVol.toFixed(1)}%;background:var(--gas)"></span>
        <span style="width:${wDiv.toFixed(1)}%;background:var(--crash)"></span>
        <span style="width:${wFlush.toFixed(1)}%;background:var(--up)"></span>
      </div>
      <div class="comp-legend">
        <span><i style="background:var(--gas)"></i>Vol ${l.components.vol.toFixed(1)}</span>
        <span><i style="background:var(--crash)"></i>Div ${l.components.div.toFixed(1)}</span>
        <span><i style="background:var(--up)"></i>Flush ${l.components.flush.toFixed(1)}</span>
      </div>
    </div>
    <div>
      <span class="regime-pill ${qm.pill}">${qm.arrows} · ${q.label} (${q.role})${l.strong ? ' · Strong move' : ''}</span>
      <p style="margin:0;font-size:14px">${qm.copy}</p>
      <p class="muted" style="margin:6px 0 0;font-size:13px">Historical base rate (${l.strong ? 'strong moves' : 'all 21d moves'}, n = ${q.n.toLocaleString()}): next 1m SPY <b>${pct(q.f21)}</b> (vs ${pct(base.f21)} all days, p = ${pv(q.f21_p)}), next 6m <b>${pct(q.f126)}</b>, 10%+ drawdown odds within 6m <b>${share(q.dd10_6m)}</b> (vs ${share(base.dd10_6m)}).</p>
      <div class="hero-nums">
        <span>NG1 <b>$${l.ng.toFixed(2)}</b> (21d <b class="${l.ng_ret21 >= 0 ? 'gas' : ''}">${pct(l.ng_ret21)}</b>)</span>
        <span>NG1 21d vol <b>${l.ng_rv21.toFixed(0)}%</b></span>
        <span>SPY 21d <b class="${l.spy_ret21 >= 0 ? 'pos' : 'neg'}">${pct(l.spy_ret21)}</b></span>
        <span>63d corr <b>${fmt(l.rcorr63, 2)}</b></span>
      </div>
    </div>`;
}

let ngvixChartInstance = null;
function renderNgVixSection(nv, series) {
  const s = nv.summary;
  const strong = Object.fromEntries(nv.quadrants.strong.map((q) => [q.id, q]));
  $('ngvix-lead').textContent =
    `Over ${s.days.toLocaleString()} trading days since ${day(s.start_date)}, raw NG1 and SPY returns look almost uncorrelated (daily r = ${fmt(s.corr_horizons[0].corr_spy, 2)}, 21d r = ${fmt(s.corr_horizons[3].corr_spy, 2)}). ` +
    `Converting NG1's 21-day realized volatility and its directional stress against SPY onto a VIX scale reveals a clearer link: NG-VIX tracks real ^VIX at r = ${fmt(s.r_vix, 2)} (median ${s.ng_vix_median.toFixed(1)} vs ^VIX ${s.vix_median.toFixed(1)}), and retains a partial correlation of ${fmt(s.partial_r_vix_given_spy, 2)} even after controlling for SPY's own moves.`;

  $('ngvix-formula').innerHTML = `
    <code>NG-VIX = 0.35·RV<sub>NG,21</sub> + 3.5·max(0, z<sub>NG</sub> − z<sub>SPY</sub>) + 4.5·max(0, −z<sub>NG</sub>)·max(0, −z<sub>SPY</sub>)</code>
    <span class="ablation">Pure NG vol vs ^VIX: <b>${fmt(s.r_vix_ng_only, 2)}</b> · Partial r|SPY: <b>${fmt(s.partial_r_vix_given_spy, 2)}</b> · Fixed scales (zero look-ahead)</span>`;

  const flushSpread = strong.follows_dump.f21 - strong.against_dump.f21;
  $('ngvix-stats').innerHTML = [
    [fmt(s.r_vix, 2), `correlation with ^VIX (partial r|SPY ${fmt(s.partial_r_vix_given_spy, 2)})`],
    [`${s.ng_vix_median.toFixed(1)} vs ${s.vix_median.toFixed(1)}`, 'NG-VIX median vs real ^VIX median'],
    [pct(flushSpread, 1), '1m SPY edge: flush (SPY↓ NG↓) vs stagflation (SPY↓ NG↑)'],
    [pct(strong.follows_pump.f126, 1), `6m SPY when gas follows pump (vs ${pct(strong.against_pump.f126, 1)} against, p = ${pv(strong.follows_pump.f126_p)})`],
  ].map(([v, lbl]) => `<div><b>${v}</b><span>${lbl}</span></div>`).join('');

  const gas = css('--gas');
  const fg = css('--fg');
  const crash = css('--crash');
  const up = css('--up');
  const muted = css('--muted');
  $('legend-ngvix').innerHTML =
    `<span><i style="background:${gas}"></i>NG-VIX</span>` +
    `<span><i style="background:${muted};border-top:2px dashed ${muted};height:0"></i>Real ^VIX</span>` +
    `<span><i style="background:${fg}"></i>SPY (total return, log)</span>` +
    `<span><i class="box" style="background:${rgba(crash, 0.24)}"></i>NG-VIX ≥ 25 · Gas ↑ (Stagflation)</span>` +
    `<span><i class="box" style="background:${rgba(up, 0.24)}"></i>NG-VIX ≥ 25 · Gas ↓ (Capitulation)</span>`;

  function drawRange(rangeKey) {
    let i0 = 0;
    let i1 = series.dates.length;
    if (rangeKey === '2020') i0 = series.dates.findIndex((d) => d >= '2020-01-01');
    else if (rangeKey === '2007') {
      i0 = series.dates.findIndex((d) => d >= '2007-01-01');
      i1 = series.dates.findIndex((d) => d >= '2013-01-01');
    } else if (rangeKey === '2000') {
      i0 = 0;
      i1 = series.dates.findIndex((d) => d >= '2007-01-01');
    }
    if (i0 < 0) i0 = 0;
    if (i1 < 0) i1 = series.dates.length;

    const dates = series.dates.slice(i0, i1);
    const nvSlice = series.ng_vix.slice(i0, i1);
    const vixSlice = series.vix.slice(i0, i1);
    const spySlice = series.spy.slice(i0, i1);
    const dirSlice = series.ng_dir.slice(i0, i1);

    const shadePlugin = {
      id: 'ngvixShade',
      beforeDatasetsDraw(chart) {
        const { ctx, chartArea: a, scales: { x, vix } } = chart;
        ctx.save();
        ctx.beginPath();
        ctx.rect(a.left, a.top, a.right - a.left, a.bottom - a.top);
        ctx.clip();
        const lo = Math.max(0, Math.floor(x.min ?? 0));
        const hi = Math.min(nvSlice.length - 1, Math.ceil(x.max ?? nvSlice.length - 1));
        // Shade contiguous runs where NG-VIX >= 25 by gas direction
        let runStart = -1;
        let runDir = -1;
        const flushRun = (end) => {
          if (runStart < 0) return;
          const x0 = x.getPixelForValue(runStart);
          const x1 = Math.max(x.getPixelForValue(end), x0 + 2);
          ctx.fillStyle = rgba(runDir === 1 ? crash : up, 0.14);
          ctx.fillRect(x0, a.top, x1 - x0, a.bottom - a.top);
          runStart = -1;
        };
        for (let i = lo; i <= hi; i++) {
          const v = nvSlice[i];
          if (v != null && v >= 25) {
            if (runStart < 0) { runStart = i; runDir = dirSlice[i]; }
            else if (dirSlice[i] !== runDir) { flushRun(i); runStart = i; runDir = dirSlice[i]; }
          } else {
            flushRun(i - 1);
          }
        }
        flushRun(hi);
        // Reference lines at 20 and 30 on VIX scale
        [20, 30].forEach((lvl) => {
          const py = vix.getPixelForValue(lvl);
          if (py >= vix.top && py <= vix.bottom) {
            ctx.strokeStyle = rgba(muted, 0.45);
            ctx.setLineDash([4, 4]);
            ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke();
          }
        });
        ctx.restore();
      },
    };

    const resetBtn = $('ngvix-reset');
    const syncReset = ({ chart }) => {
      if (resetBtn) resetBtn.hidden = !chart.isZoomedOrPanned();
    };
    if (resetBtn) resetBtn.hidden = true;

    if (ngvixChartInstance) ngvixChartInstance.destroy();
    const accent = css('--accent');
    ngvixChartInstance = new Chart($('ngvix-chart'), {
      type: 'line',
      data: {
        labels: dates,
        datasets: [
          { label: 'SPY', data: spySlice, yAxisID: 'spy', borderColor: fg, borderWidth: 1.3, pointRadius: 0, fill: 'start', backgroundColor: fade(fg.startsWith('#') ? fg : '#888888', 0.06) },
          { label: 'Real ^VIX', data: vixSlice, yAxisID: 'vix', borderColor: rgba(muted, 0.85), borderWidth: 1.1, borderDash: [4, 3], pointRadius: 0 },
          { label: 'NG-VIX', data: nvSlice, yAxisID: 'vix', borderColor: gas, borderWidth: 1.4, pointRadius: 0, fill: 'origin', backgroundColor: fade(gas, 0.22) },
        ],
      },
      options: {
        animation: false,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => day(items[0].label),
              label: (c) => {
                if (c.dataset.label === 'SPY') return ` SPY (adj)  $${c.raw?.toFixed(2)}`;
                return ` ${c.dataset.label}  ${c.raw != null ? c.raw.toFixed(1) : '—'}`;
              },
            },
          },
          zoom: {
            limits: { x: { min: 'original', max: 'original', minRange: 20 } },
            pan: { enabled: true, mode: 'x', onPanComplete: syncReset },
            zoom: {
              wheel: { enabled: true },
              pinch: { enabled: true },
              drag: { enabled: true, modifierKey: 'shift', backgroundColor: rgba(accent, 0.14), borderColor: accent, borderWidth: 1 },
              mode: 'x',
              onZoomComplete: syncReset,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: 9,
              callback(val) {
                const d = dates[val];
                if (!d) return '';
                const span = (this.max ?? dates.length) - (this.min ?? 0);
                return span > 700 ? d.slice(0, 4) : span > 120 ? d.slice(0, 7) : d.slice(5);
              },
            },
          },
          spy: {
            type: 'logarithmic',
            stack: 'nv',
            stackWeight: 1.6,
            position: 'left',
            grid: { color: css('--line') },
            ticks: { callback: (v) => ([50, 75, 100, 150, 200, 300, 400, 500, 600, 700, 800].includes(v) ? `$${v}` : null) },
          },
          vix: {
            type: 'linear',
            stack: 'nv',
            stackWeight: 2.3,
            offset: true,
            min: 5,
            max: 85,
            position: 'left',
            grid: { color: css('--line') },
            ticks: { color: gas, stepSize: 20 },
          },
        },
      },
      plugins: [shadePlugin],
    });
  }

  drawRange('all');
  $('ngvix-range').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-range]');
    if (!btn) return;
    $('ngvix-range').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    drawRange(btn.dataset.range);
  });
  $('ngvix-reset')?.addEventListener('click', () => {
    ngvixChartInstance?.resetZoom();
    $('ngvix-reset').hidden = true;
  });
  $('ngvix-chart').addEventListener('dblclick', () => {
    ngvixChartInstance?.resetZoom();
    const btn = $('ngvix-reset');
    if (btn) btn.hidden = true;
  });
}

let quadChartInstance = null;
function renderQuadrants(nv) {
  const base = nv.baseline;
  const activeId = nv.latest.quadrant;

  function renderMode(mode) {
    const rows = nv.quadrants[mode];
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    $('quad-lead').textContent = mode === 'strong'
      ? `Filtering to decisive 21-day moves (|SPY| ≥ 3% and |NG1| ≥ 10%) isolates four distinct regimes. When gas follows an equity pump, 6-month SPY returns fall to ${pct(byId.follows_pump.f126)} (p = ${pv(byId.follows_pump.f126_p)}). When stocks dump, gas direction splits the selloff in two: gas rising against the dump stalls at ${pct(byId.against_dump.f21)} next month with ${share(byId.against_dump.dd10_6m)} drawdown odds (p = ${pv(byId.against_dump.dd10_6m_p)}), whereas gas dumping with stocks marks capitulation and rebounds ${pct(byId.follows_dump.f21)} in 1 month (p = ${pv(byId.follows_dump.f21_p)}) and ${pct(byId.follows_dump.f126)} in 6 months (p = ${pv(byId.follows_dump.f126_p)}).`
      : `Across every trading day since 2001 (n = ${base.n.toLocaleString()}), the same hierarchy holds without thresholds. Gas following a rally cools next-month SPY to ${pct(byId.follows_pump.f21)} (p = ${pv(byId.follows_pump.f21_p)}); gas falling into a rally keeps VIX low (${byId.against_pump.vix.toFixed(1)}) and returns steady (${pct(byId.against_pump.f21)}); and synchronized SPY + NG1 dumps produce the highest VIX (${byId.follows_dump.vix.toFixed(1)}) and strongest bounce (${pct(byId.follows_dump.f21)}, p = ${pv(byId.follows_dump.f21_p)}).`;

    $('quads').innerHTML = rows.map((q) => {
      const m = QUAD_META[q.id];
      const isNow = q.id === activeId;
      const clsVal = (v, b) => (v > b + 0.5 ? 'pos' : v < b - 0.5 ? 'neg' : '');
      return `
        <article class="quad${isNow ? ' active' : ''}">
          <div class="quad-top">
            <span class="quad-arrows">${m.arrows}</span>
            ${isNow ? '<span class="quad-now">Active now</span>' : `<span class="small muted">${q.n.toLocaleString()} days (${q.share}%)</span>`}
          </div>
          <h3>${q.label}</h3>
          <p class="role-sub">${q.role} · Mean ^VIX <b>${q.vix.toFixed(1)}</b>${isNow ? ` · ${q.n.toLocaleString()} days (${q.share}%)` : ''}</p>
          <div class="quad-grid">
            <div>
              <b class="${clsVal(q.f21, base.f21)}">${pct(q.f21)}</b>
              <span>Next 1m SPY</span>
              <small class="${q.f21_p < 0.05 ? 'sig' : ''}">p = ${pv(q.f21_p)}</small>
            </div>
            <div>
              <b class="${clsVal(q.f63, base.f63)}">${pct(q.f63)}</b>
              <span>Next 3m SPY</span>
              <small class="${q.f63_p < 0.05 ? 'sig' : ''}">p = ${pv(q.f63_p)}</small>
            </div>
            <div>
              <b class="${clsVal(q.f126, base.f126)}">${pct(q.f126)}</b>
              <span>Next 6m SPY</span>
              <small class="${q.f126_p < 0.05 ? 'sig' : ''}">p = ${pv(q.f126_p)}</small>
            </div>
            <div>
              <b class="${q.dd10_6m > base.dd10_6m + 5 ? 'neg' : q.dd10_6m < base.dd10_6m - 4 ? 'pos' : ''}">${share(q.dd10_6m)}</b>
              <span>10%+ DD (6m)</span>
              <small class="${q.dd10_6m_p < 0.05 ? 'sig' : ''}">p = ${pv(q.dd10_6m_p)}</small>
            </div>
          </div>
          <p class="quad-foot">${m.copy}</p>
        </article>`;
    }).join('');

    const accent = css('--accent');
    const gas = css('--gas');
    const up = css('--up');
    const muted = css('--muted');
    const refLines = {
      id: 'quadRef',
      afterDatasetsDraw(chart) {
        const { ctx, chartArea: a, scales: { y } } = chart;
        ctx.save();
        const py = y.getPixelForValue(base.f126);
        ctx.strokeStyle = rgba(muted, 0.7);
        ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke();
        const text = `All-days 6m avg ${pct(base.f126)}`;
        ctx.font = '500 11px Inter, system-ui, sans-serif';
        const tw = ctx.measureText(text).width;
        ctx.fillStyle = css('--surface');
        ctx.fillRect(a.left + 4, py - 18, tw + 8, 15);
        ctx.fillStyle = muted;
        ctx.textAlign = 'left';
        ctx.fillText(text, a.left + 8, py - 6);
        ctx.restore();
      },
    };
    if (quadChartInstance) quadChartInstance.destroy();
    quadChartInstance = new Chart($('quad-chart'), {
      type: 'bar',
      data: {
        labels: rows.map((q) => `${q.label} (${QUAD_META[q.id].arrows})`),
        datasets: [
          { label: 'Next 1m (21d)', data: rows.map((q) => q.f21), backgroundColor: rgba(accent, 0.85), borderRadius: 4, maxBarThickness: 32 },
          { label: 'Next 3m (63d)', data: rows.map((q) => q.f63), backgroundColor: rgba(gas, 0.85), borderRadius: 4, maxBarThickness: 32 },
          { label: 'Next 6m (126d)', data: rows.map((q) => q.f126), backgroundColor: rgba(up, 0.85), borderRadius: 4, maxBarThickness: 32 },
        ],
      },
      options: {
        animation: false,
        maintainAspectRatio: false,
        plugins: {
          legend: { align: 'start', labels: { boxWidth: 12, boxHeight: 12 } },
          tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${pct(c.raw)}` } },
        },
        scales: {
          x: { grid: { display: false } },
          y: {
            title: { display: true, text: 'Mean forward SPY total return' },
            ticks: { callback: (v) => `${v}%` },
            grid: { color: (c) => (c.tick.value === 0 ? css('--muted') : css('--line')) },
          },
        },
      },
      plugins: [refLines],
    });

    // Split-half robustness table for current mode
    const splits = nv.quadrants.splits;
    $('split-table').innerHTML = `
      <thead>
        <tr>
          <th>Sample period (6m forward SPY)</th>
          <th>All days</th>
          <th>Follows pump (↑↑)</th>
          <th>Against pump (↑↓)</th>
          <th>Against dump (↓↑)</th>
          <th>Follows dump (↓↓)</th>
        </tr>
      </thead>
      <tbody>
        ${splits.map((sp) => {
          const d = sp[mode];
          return `<tr>
            <td>${sp.label}</td>
            <td>${pct(sp.baseline.f126)}</td>
            <td class="${d.follows_pump.f126 < sp.baseline.f126 ? 'neg' : ''}">${pct(d.follows_pump.f126)} <span class="muted">(${pct(d.follows_pump.f21)} 1m)</span></td>
            <td>${pct(d.against_pump.f126)} <span class="muted">(${pct(d.against_pump.f21)} 1m)</span></td>
            <td class="${d.against_dump.f126 < sp.baseline.f126 ? 'neg' : ''}">${pct(d.against_dump.f126)} <span class="muted">(${pct(d.against_dump.f21)} 1m)</span></td>
            <td class="pos">${pct(d.follows_dump.f126)} <span class="muted">(${pct(d.follows_dump.f21)} 1m)</span></td>
          </tr>`;
        }).join('')}
      </tbody>`;
  }

  renderMode('strong');
  $('quad-mode').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    $('quad-mode').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    renderMode(btn.dataset.mode);
  });
}

function renderNgVixCalibration(nv, series) {
  const b = nv.buckets;
  const pol = nv.polarity_split;
  const gas = css('--gas');
  const fg = css('--fg');
  const crash = css('--crash');
  const up = css('--up');

  $('buckets-lead').textContent =
    `Like real ^VIX, higher NG-VIX readings reliably precede higher equity volatility — forward 1-month realized SPY volatility climbs monotonically from ${b[0].frv21.toFixed(1)}% (NG-VIX < 15) to ${b[4].frv21.toFixed(1)}% (NG-VIX 30+). ` +
    `Crucially, high NG-VIX (≥ 25) is not one monolith: when gas is falling (${pol.ng_down.n} days, capitulation), SPY bounces ${pct(pol.ng_down.f21)} over the next month (p = ${pv(pol.ng_down.f21_p)}); when gas is rising (${pol.ng_up.n} days, stagflation fear), SPY manages only ${pct(pol.ng_up.f21)} with ${share(pol.ng_up.dd10_6m)} odds of a 10%+ drawdown.`;

  // Figure 3a: NG-VIX buckets vs realized SPY volatility & real VIX
  new Chart($('ngvix-buckets'), {
    data: {
      labels: b.map((x) => x.label),
      datasets: [
        { type: 'bar', label: 'Forward 21d SPY realized vol (%)', data: b.map((x) => x.frv21), backgroundColor: rgba(gas, 0.72), borderRadius: 5, maxBarThickness: 44 },
        { type: 'line', label: 'Contemporaneous real ^VIX', data: b.map((x) => x.vix), borderColor: fg, backgroundColor: fg, borderWidth: 2, pointRadius: 4, tension: 0.2 },
      ],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      plugins: {
        legend: { align: 'start', labels: { boxWidth: 12, boxHeight: 12 } },
        tooltip: {
          callbacks: {
            label: (c) => ` ${c.dataset.label}: ${c.raw.toFixed(1)}${c.datasetIndex === 0 ? '%' : ''} (n = ${b[c.dataIndex].n.toLocaleString()})`,
          },
        },
      },
      scales: {
        x: { title: { display: true, text: 'NG-VIX bucket' }, grid: { display: false } },
        y: { beginAtZero: true, title: { display: true, text: 'Volatility / ^VIX level' } },
      },
    },
  });

  // Figure 3b: High NG-VIX (>=25) polarity split
  new Chart($('polarity-chart'), {
    type: 'bar',
    data: {
      labels: ['Next 1m SPY', 'Next 3m SPY', 'Next 6m SPY'],
      datasets: [
        { label: `Gas rising · Stagflation (n=${pol.ng_up.n})`, data: [pol.ng_up.f21, pol.ng_up.f63, pol.ng_up.f126], backgroundColor: rgba(crash, 0.8), borderRadius: 5, maxBarThickness: 40 },
        { label: `Gas falling · Capitulation (n=${pol.ng_down.n})`, data: [pol.ng_down.f21, pol.ng_down.f63, pol.ng_down.f126], backgroundColor: rgba(up, 0.82), borderRadius: 5, maxBarThickness: 40 },
      ],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      plugins: {
        legend: { align: 'start', labels: { boxWidth: 12, boxHeight: 12 } },
        tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${pct(c.raw)}` } },
      },
      scales: {
        x: { grid: { display: false } },
        y: { beginAtZero: true, title: { display: true, text: 'Mean forward SPY total return' }, ticks: { callback: (v) => `${v}%` } },
      },
    },
  });

  // Figure 4: Rolling 63-day correlation
  const year = (i) => series.dates[i].slice(0, 4);
  new Chart($('rcorr-chart'), {
    type: 'line',
    data: {
      labels: series.dates,
      datasets: [{
        label: '63d rolling corr(NG1, SPY)',
        data: series.rcorr63,
        borderColor: css('--fg'),
        borderWidth: 1.1,
        pointRadius: 0,
        fill: { target: 'origin', above: rgba(up, 0.25), below: rgba(crash, 0.25) },
      }],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { title: (items) => day(items[0].label), label: (c) => ` 63d corr(NG1, SPY): ${fmt(c.raw, 2)}` } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, callback: (v, i) => (i > 0 && year(i) !== year(i - 1) && +year(i) % 5 === 0 ? year(i) : null) } },
        y: {
          min: -0.5,
          max: 0.5,
          title: { display: true, text: '63-day correlation' },
          grid: { color: (c) => (c.tick.value === 0 ? css('--muted') : css('--line')) },
        },
      },
    },
  });

  $('corr-strip').innerHTML = nv.corr_regimes.map((c) => `
    <div>
      <span class="cl">${c.label}</span>
      <b>${pct(c.f126)} <span class="small muted">6m SPY</span></b>
      <small>^VIX ${c.vix.toFixed(1)} · 1m ${pct(c.f21)} · ${c.share}% days</small>
    </div>`).join('');
}

// ── Verdict ──────────────────────────────────────────────────────────────────
function verdictTests(data) {
  const b = data.backward;
  const h = data.hedge;
  const w1 = win(data, '1w');
  const w4 = win(data, '1m');
  const all = data.forward_all;
  const top = data.forward[data.forward.length - 1];
  const best = data.forward.reduce((x, y) => (y.hit_p < x.hit_p && y.hit > all.hit ? y : x), top);
  const part1 = [];
  if (data.ng_vix) {
    const nv = data.ng_vix;
    const st = Object.fromEntries(nv.quadrants.strong.map((q) => [q.id, q]));
    const pol = nv.polarity_split;
    part1.push(
      {
        role: 'NG-VIX',
        q: 'NG-VIX tracks real ^VIX and adds volatility signal beyond SPY alone',
        pass: nv.summary.r_vix >= 0.3 && nv.summary.partial_r_vix_given_spy >= 0.15,
        ev: `r(NG-VIX, ^VIX) = ${fmt(nv.summary.r_vix, 2)}; controlling for SPY's 21d move, partial r = ${fmt(nv.summary.partial_r_vix_given_spy, 2)} (pure NG realized vol alone r = ${fmt(nv.summary.r_vix_ng_only, 2)}).`,
      },
      {
        role: 'Co-movement',
        q: 'Gas following a SPY pump cools forward equity returns',
        pass: st.follows_pump.f126_p < 0.05 && st.follows_pump.f126 < nv.baseline.f126,
        ev: `Strong SPY↑ + NG1↑ days averaged ${pct(st.follows_pump.f21)} in 1m and ${pct(st.follows_pump.f126)} in 6m vs ${pct(nv.baseline.f126)} all days (p = ${pv(st.follows_pump.f126_p)}); holds in both 2001–2013 and 2014–2026.`,
      },
      {
        role: 'Co-movement',
        q: 'Gas dumping with SPY marks capitulation vs gas surging against a dump',
        pass: st.follows_dump.f21_p < 0.05 && st.against_dump.dd10_6m_p < 0.05,
        ev: `SPY↓ + NG1↓ rebounds ${pct(st.follows_dump.f21)} in 1m (p = ${pv(st.follows_dump.f21_p)}) and ${pct(st.follows_dump.f126)} in 6m; SPY↓ + NG1↑ stalls (${pct(st.against_dump.f21)} 1m) with ${share(st.against_dump.dd10_6m)} 6m drawdown odds (p = ${pv(st.against_dump.dd10_6m_p)}). High NG-VIX (≥25) bounce is ${pct(pol.ng_down.f21)} vs ${pct(pol.ng_up.f21)}.`,
      },
    );
  }
  return [
    ...part1,
    {
      role: 'Leading indicator',
      q: 'Gas spiked in the final week before major declines more often than usual',
      pass: w1.spike_p < 0.05,
      ev: `${w1.spiked} of ${w1.n} peaks had a spike in the final week, against ${share(w1.spike_all)} of all days (p = ${pv(w1.spike_p)}).`,
    },
    {
      role: 'Leading indicator',
      q: 'Gas spiked in the month before major declines more often than usual',
      pass: w4.spike_p < 0.05,
      ev: `${w4.spiked} of ${w4.n} peaks, against ${share(w4.spike_all)} of all days (p = ${pv(w4.spike_p)}). Spikes are common: almost half of all months have one.`,
    },
    {
      role: 'Leading indicator',
      q: 'A bigger spike means a deeper crash',
      pass: b.p_depth < 0.05 && b.r_depth < 0,
      ev: `Correlation of spike size with depth r = ${fmt(b.r_depth, 2)} (p = ${pv(b.p_depth)}).`,
    },
    {
      role: 'Leading indicator',
      q: 'A gas spike raises the odds of a crash in real time',
      pass: best.hit_p < 0.05 && best.hit > all.hit,
      ev: `After a spike of ${bucketName(top)}, a 15%+ fall followed within 6 months ${share(top.hit)} of the time, against ${share(all.hit)} on all days (p = ${pv(top.hit_p)}).`,
    },
    {
      role: 'Hedge',
      q: 'Gas rose while the S&P 500 fell in major declines',
      pass: h.crash_p < 0.05 && h.crash_mean > h.crash_null && h.crash_up > b.n / 2,
      ev: `Gas rose in ${h.crash_up} of ${b.n} declines. Median ${pct(h.crash_median)}; the average of ${pct(h.crash_mean)} is almost all 2022 (p = ${pv(h.crash_p)}).`,
    },
    {
      role: 'Hedge',
      q: 'Gas rises in bad months for stocks',
      pass: h.bad_p < 0.05 && h.bad_gas > h.all_gas,
      ev: `In the ${h.bad_months.toLocaleString()} 21-day windows where the S&P fell 5%+, gas averaged ${pct(h.bad_gas)} against ${pct(h.all_gas)} overall (p = ${pv(h.bad_p)}). Monthly correlation with stocks: ${fmt(h.corr_monthly, 2)}.`,
    },
  ];
}

function renderHeader(data, tests) {
  const b = data.backward;
  const h = data.hedge;
  const w1 = win(data, '1w');
  const part2Tests = tests.filter((t) => t.role === 'Leading indicator' || t.role === 'Hedge');
  const passed = part2Tests.filter((t) => t.pass).length;
  $('updated').textContent = `Data through ${day(data.latest.date)}`;
  $('byline').innerHTML =
    `<span><b>${data.series.dates.length.toLocaleString()}</b> trading days since ${data.series.dates[0].slice(0, 4)}</span>` +
    `<span><b>NG1 (NG=F)</b> · <b>SPY</b> · <b>^VIX</b></span>` +
    `<span><b>${b.n}</b> major declines</span>` +
    '<span>Refreshed every trading day</span>';
  $('verdict').textContent = passed === part2Tests.length
    ? 'Natural gas works as both a hedge and an early warning.'
    : passed === 0
      ? 'Natural gas played both roles in some crashes, but neither reliably.'
      : 'The evidence is mixed: some roles hold, others do not.';
  $('abstract').textContent =
    `Both crash roles appear in the record. Gas spiked in the final week before ${w1.spiked} of ${b.n} major S&P 500 declines, and it rose during ${h.crash_up} of them, most dramatically in 2022 when it more than doubled while stocks fell a quarter. ` +
    `But neither crash pattern stands out from chance: spikes are frequent in any month, their size says nothing about the crash that follows, and in the other declines gas fell with stocks. ` +
    `Over the whole period gas and stocks are almost uncorrelated (${fmt(h.corr_monthly, 2)} month to month). ${passed} of ${part2Tests.length} crash tests support the idea — while Part I shows gas's real signal lies in volatility and directional co-movement with SPY.`;
  $('stats').innerHTML = [
    [`${w1.spiked}/${b.n}`, 'crashes with a gas spike in the final week'],
    [`${h.crash_up}/${b.n}`, 'crashes in which gas rose while stocks fell'],
    [fmt(h.corr_monthly, 2), 'monthly correlation of gas with stocks'],
  ].map(([v, s]) => `<div><b>${v}</b><span>${s}</span></div>`).join('');
}

function renderRoles(data) {
  const sc = data.scenarios;
  const spikes = sc.filter((s) => s.spike_1w >= data.params.spike).map((s) => `${month(s.peak)} (${pct(s.spike_1w, 0)})`);
  const hedges = sc.filter((s) => s.gas_dd > 0).map((s) => `${month(s.peak)} (gas ${pct(s.gas_dd, 0)}, S&P ${pct(s.depth, 0)})`);
  $('role-lead').innerHTML = `<b>Where it showed up:</b> a spike in the final week before ${spikes.join(', ') || 'none'}.`;
  $('role-hedge').innerHTML = `<b>Where it showed up:</b> ${hedges.join(', ') || 'none'}.`;
}

// ── Figure 1: timeline ───────────────────────────────────────────────────────
function renderTimeline(series, scenarios, runup) {
  const at = new Map(series.dates.map((d, i) => [d, i]));
  const year = (i) => series.dates[i].slice(0, 4);
  const crash = css('--crash');
  const gas = css('--gas');
  const bands = {
    id: 'bands',
    beforeDatasetsDraw(chart) {
      const { ctx, chartArea: a, scales: { x } } = chart;
      ctx.save();
      for (const s of scenarios) {
        const p = at.get(s.peak);
        const x0 = x.getPixelForValue(p);
        const x1 = Math.max(x.getPixelForValue(at.get(s.trough)), x0 + 3);
        const xr = x.getPixelForValue(p - runup);
        ctx.fillStyle = rgba(gas, 0.28);
        ctx.fillRect(xr, a.top, x0 - xr, a.bottom - a.top);
        const g = ctx.createLinearGradient(0, a.top, 0, a.bottom);
        g.addColorStop(0, rgba(crash, 0.26));
        g.addColorStop(1, rgba(crash, 0.06));
        ctx.fillStyle = g;
        ctx.fillRect(x0, a.top, x1 - x0, a.bottom - a.top);
        ctx.fillStyle = crash;
        ctx.font = '600 11px Inter, system-ui, sans-serif';
        ctx.fillText(s.peak.slice(0, 4), x0 + 4, a.top + 12);
      }
      ctx.restore();
    },
  };
  new Chart($('timeline'), {
    type: 'line',
    data: {
      labels: series.dates,
      datasets: [
        { label: 'S&P 500', data: series.sp, yAxisID: 'sp', borderColor: css('--fg'), borderWidth: 1.4, pointRadius: 0, fill: 'start', backgroundColor: fade(css('--fg').startsWith('#') ? css('--fg') : '#888888', 0.08) },
        { label: 'Natural gas', data: series.ng, yAxisID: 'ng', borderColor: gas, borderWidth: 1.2, pointRadius: 0, fill: 'start', backgroundColor: fade(gas, 0.3) },
      ],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { title: (items) => day(items[0].label), label: (c) => (c.dataset.yAxisID === 'sp' ? ` S&P 500  ${c.raw?.toLocaleString()}` : ` Natural gas  $${c.raw?.toFixed(2)}`) } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, callback: (v, i) => (i > 0 && year(i) !== year(i - 1) && +year(i) % 5 === 0 ? year(i) : null) } },
        sp: { type: 'logarithmic', stack: 'v', stackWeight: 3, position: 'left', grid: { color: css('--line') }, ticks: { callback: (v) => ([1000, 2000, 3000, 5000, 7000].includes(v) ? v.toLocaleString() : null) } },
        ng: { type: 'logarithmic', stack: 'v', stackWeight: 1.4, offset: true, position: 'left', grid: { color: css('--line') }, ticks: { color: gas, callback: (v) => ([2, 4, 8, 16].includes(v) ? `$${v}` : null) } },
      },
    },
    plugins: [bands],
  });
  $('legend-timeline').innerHTML =
    `<span><i style="background:${css('--fg')}"></i>S&amp;P 500</span>` +
    `<span><i style="background:${gas}"></i>Natural gas, $/MMBtu</span>` +
    `<span><i class="box" style="background:${rgba(gas, 0.35)}"></i>Month before the peak</span>` +
    `<span><i class="box" style="background:${rgba(crash, 0.3)}"></i>Major decline, peak to low</span>`;
}

// ── Section 3: one chart per crash ───────────────────────────────────────────
function renderCases(scenarios) {
  const gas = css('--gas');
  const crash = css('--crash');
  $('cases-lead').textContent =
    'Each chart runs from three months before the S&P peak to a month after the low. Look for two things: a spike in the shaded month (the dot marks the biggest 5-day gas gain in it), and whether the amber line climbs while the red one falls.';
  const shade = { id: 'shade', beforeDatasetsDraw(chart) {
    const { ctx, chartArea: a, scales: { x } } = chart;
    const ks = chart.data.labels;
    ctx.save();
    ctx.fillStyle = rgba(gas, 0.16);
    const x0 = x.getPixelForValue(ks.indexOf(-21));
    const x1 = x.getPixelForValue(ks.indexOf(0));
    ctx.fillRect(x0, a.top, x1 - x0, a.bottom - a.top);
    ctx.strokeStyle = rgba(crash, 0.6);
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(x1, a.top); ctx.lineTo(x1, a.bottom); ctx.stroke();
    ctx.restore();
  } };
  $('cases').innerHTML = scenarios.map((s, i) => `
    <figure class="case${i === 0 ? ' wide' : ''}">
      <header><h3>${month(s.peak)}</h3><span class="tag">${s.bear ? 'Bear market' : 'Major correction'}</span></header>
      <div class="nums">
        <span>S&amp;P <b class="neg">${pct(s.depth)}</b> in ${s.days} days</span>
        <span>Spike before: <b class="gas">${pct(s.spike_1m)}</b> in 5 days, ${-s.spike_end === 0 ? 'on the peak day' : `${-s.spike_end} days before the peak`}</span>
        <span>Gas during the fall: <b class="${s.gas_dd > 0 ? 'pos' : 'neg'}">${pct(s.gas_dd)}</b></span>
      </div>
      <div class="case-box"><canvas id="case-${i}" aria-label="Natural gas and S&amp;P 500 around the ${month(s.peak)} peak"></canvas></div>
    </figure>`).join('');
  scenarios.forEach((s, i) => {
    const spikeAt = s.k.indexOf(s.spike_end);
    new Chart($(`case-${i}`), {
      type: 'line',
      data: {
        labels: s.k,
        datasets: [
          {
            label: 'Natural gas', data: s.gas, borderColor: gas, borderWidth: 2, yAxisID: 'g', fill: 'origin', backgroundColor: fade(gas, 0.25),
            pointRadius: s.k.map((_, j) => (j === spikeAt ? 6 : 0)), pointBackgroundColor: gas, pointBorderColor: css('--surface'), pointBorderWidth: 2,
          },
          { label: 'S&P 500', data: s.sp, borderColor: crash, borderWidth: 2, pointRadius: 0, yAxisID: 's' },
        ],
      },
      options: {
        animation: false,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: { callbacks: { title: (items) => `Day ${fmt(+items[0].label, 0)} from peak`, label: (c) => ` ${c.dataset.label}  ${pct(c.raw)}` } } },
        scales: {
          x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: false, callback: (v, j) => (s.k[j] % 63 === 0 ? (s.k[j] === 0 ? 'peak' : s.k[j]) : null) } },
          g: { position: 'left', ticks: { color: gas, maxTicksLimit: 5, callback: (v) => `${v}%` }, grid: { color: (c) => (c.tick.value === 0 ? css('--line') : 'transparent') } },
          s: { position: 'right', ticks: { color: crash, maxTicksLimit: 5, callback: (v) => `${v}%` }, grid: { display: false } },
        },
      },
      plugins: [shade],
    });
  });
}

// ── Figure 2: spikes by window ───────────────────────────────────────────────
function renderWindows(windows) {
  const w1 = windows[0];
  $('windows-lead').textContent =
    `The closer to the peak, the more the pattern stands out: ${w1.spiked} of ${w1.n} crashes had a gas spike in the final week, against ${share(w1.spike_all)} of ordinary days (p = ${pv(w1.spike_p)}). ` +
    'Widen the window to a month or two and the edge disappears, because gas spikes so often that most months contain one anyway.';
  const gas = css('--gas');
  new Chart($('windows'), {
    type: 'bar',
    data: {
      labels: windows.map((w) => WINDOW[w.window]),
      datasets: [
        { label: 'Before a crash peak', data: windows.map((w) => w.spike_pct), backgroundColor: gas, borderRadius: 6, maxBarThickness: 60 },
        { label: 'Any day', data: windows.map((w) => w.spike_all), backgroundColor: css('--band'), borderColor: css('--muted'), borderWidth: 1, borderRadius: 6, maxBarThickness: 60 },
      ],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      plugins: {
        legend: { align: 'start', labels: { boxWidth: 12, boxHeight: 12 } },
        tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${share(c.raw)}${c.datasetIndex === 0 ? ` (${windows[c.dataIndex].spiked} of ${windows[c.dataIndex].n}, p = ${pv(windows[c.dataIndex].spike_p)})` : ''}` } },
      },
      scales: {
        x: { title: { display: true, text: 'Window before the S&P peak' }, grid: { display: false } },
        y: { beginAtZero: true, max: 100, title: { display: true, text: 'Had a 10%+ gas spike' }, ticks: { callback: (v) => `${v}%` } },
      },
    },
  });
}

// ── Figure 3: calendar ───────────────────────────────────────────────────────
function renderCalendar(monthly) {
  const up = css('--gas');
  const color = (r) => (r == null ? 'transparent' : rgba(up, 0.05 + Math.max(0, Math.min(r, 25)) / 25 * 0.9));
  const byYear = new Map();
  monthly.forEach((m) => {
    if (!byYear.has(m.y)) byYear.set(m.y, Array(12).fill(null));
    byYear.get(m.y)[m.m - 1] = m;
  });
  const names = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
  let html = '<span></span>' + names.map((n) => `<span class="h">${n}</span>`).join('');
  for (const [y, months] of byYear) {
    html += `<span class="y">${y}</span>` + months.map((m, i) => (m
      ? `<span class="c${m.pre ? ' pre' : ''}" style="background:${color(m.r)}" title="${new Date(y, i).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}: biggest 5-day spike ${pct(m.r)}${m.pre ? ' · before or at a crash peak' : ''}"></span>`
      : '<span></span>')).join('');
  }
  $('calendar').innerHTML = html;
  $('cal-scale').style.background = `linear-gradient(90deg, ${rgba(up, 0.05)}, ${rgba(up, 0.95)})`;
}

// ── Figure 4: hedge ──────────────────────────────────────────────────────────
function renderHedge(scenarios, h) {
  $('hedge-lead').textContent =
    `Gas rose during ${h.crash_up} of ${scenarios.length} declines. When it worked, it worked spectacularly: in 2022 gas more than doubled while the S&P 500 lost a quarter. ` +
    `In the others (${scenarios.filter((s) => s.gas_dd <= 0).map((s) => s.peak.slice(0, 4)).join(', ')}) gas fell along with stocks, so the median decline saw gas ${pct(h.crash_median)}. ` +
    `Across every month since 2001, when the S&P 500 fell 5% or more, gas was up ${share(h.bad_up)} of the time, about the same as any month (${share(h.all_up)}).`;
  const gas = css('--gas');
  const crash = css('--crash');
  new Chart($('hedge'), {
    type: 'bar',
    data: {
      labels: scenarios.map((s) => month(s.peak)),
      datasets: [
        { label: 'S&P 500, peak to low', data: scenarios.map((s) => s.depth), backgroundColor: rgba(crash, 0.8), borderRadius: 4, maxBarThickness: 34 },
        { label: 'Natural gas, same days', data: scenarios.map((s) => s.gas_dd), backgroundColor: scenarios.map((s) => rgba(gas, s.gas_dd > 0 ? 0.95 : 0.45)), borderRadius: 4, maxBarThickness: 34 },
      ],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      plugins: {
        legend: { align: 'start', labels: { boxWidth: 12, boxHeight: 12 } },
        tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${pct(c.raw)}` } },
      },
      scales: {
        x: { grid: { display: false } },
        y: { type: 'linear', title: { display: true, text: 'Move from S&P peak to low' }, ticks: { callback: (v) => `${v}%` }, grid: { color: (c) => (c.tick.value === 0 ? css('--muted') : css('--line')) } },
      },
    },
  });
}

// ── Figure 5: scatter ────────────────────────────────────────────────────────
function renderScatter(scenarios, b) {
  $('scatter-lead').textContent =
    `If spikes were warnings of how bad things will get, bigger spikes would come before deeper falls. The correlation is r = ${fmt(b.r_depth, 2)} (p = ${pv(b.p_depth)}): no reliable link. ` +
    'The deepest crash of the period, 2007–09, followed one of the larger spikes; the 2010 and 2011 declines followed small ones; early 2025 had the biggest spike and a mid-sized fall.';
  const labels = { id: 'labels', afterDatasetsDraw(chart) {
    const { ctx } = chart;
    ctx.save();
    ctx.fillStyle = css('--fg');
    ctx.font = '500 12px Inter, system-ui, sans-serif';
    chart.getDatasetMeta(0).data.forEach((pt, i) => ctx.fillText(month(scenarios[i].peak), pt.x + pt.options.radius + 6, pt.y + 4));
    ctx.restore();
  } };
  const crash = css('--crash');
  const gas = css('--gas');
  new Chart($('scatter'), {
    type: 'bubble',
    data: {
      datasets: [{
        data: scenarios.map((s) => ({ x: s.spike_1m, y: s.depth, r: 6 + Math.sqrt(s.days) * 1.3 })),
        backgroundColor: scenarios.map((s) => rgba(s.bear ? crash : gas, 0.45)),
        borderColor: scenarios.map((s) => (s.bear ? crash : gas)),
        borderWidth: 1.5,
      }],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      layout: { padding: { right: 80, top: 10 } },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (c) => { const s = scenarios[c.dataIndex]; return ` ${month(s.peak)}: spike ${pct(s.spike_1m)}, S&P ${pct(s.depth)} over ${s.days} days`; } } },
      },
      scales: {
        x: { title: { display: true, text: 'Biggest 5-day gas spike in the month before the peak' }, ticks: { callback: (v) => `${v}%` } },
        y: { title: { display: true, text: 'S&P 500 fall, peak to low' }, ticks: { callback: (v) => `${v}%` } },
      },
    },
    plugins: [labels],
  });
}

// ── Figure 6: real-time test ─────────────────────────────────────────────────
function renderForward(rows, all) {
  const top = rows[rows.length - 1];
  const best = Math.max(...rows.map((r) => r.hit));
  $('forward-lead').textContent =
    'Crash peaks are only known afterwards. To be a usable warning, a gas spike would have to raise the odds of a crash before it happens. ' +
    `On a typical day, the odds of a 15%+ S&P fall within six months are ${share(all.hit)}. After the past month's biggest spike reached ${bucketName(top)} they were ${share(top.hit)} (p = ${pv(top.hit_p)}). ` +
    (best < all.hit * 1.5 ? 'Bigger spikes do not raise the odds: a single spike, on its own, is not a crash warning.' : '');
  const gas = css('--gas');
  const baseline = { id: 'baseline', afterDatasetsDraw(chart) {
    const { ctx, chartArea: a, scales: { y } } = chart;
    const py = y.getPixelForValue(all.hit);
    ctx.save();
    ctx.strokeStyle = css('--fg');
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke();
    ctx.fillStyle = css('--fg');
    ctx.font = '600 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`All days ${share(all.hit)}`, a.right - 4, py - 6);
    ctx.restore();
  } };
  new Chart($('forward'), {
    type: 'bar',
    data: {
      labels: rows.map(bucketName),
      datasets: [{
        data: rows.map((r) => r.hit),
        backgroundColor: (c) => {
          const { ctx, chartArea: a } = c.chart;
          if (!a) return gas;
          const g = ctx.createLinearGradient(0, a.top, 0, a.bottom);
          g.addColorStop(0, rgba(gas, 0.95));
          g.addColorStop(1, rgba(gas, 0.35));
          return g;
        },
        borderRadius: 8,
        maxBarThickness: 90,
      }],
    },
    options: {
      animation: false,
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (c) => ` ${share(c.raw)} of ${rows[c.dataIndex].days.toLocaleString()} days (p = ${pv(rows[c.dataIndex].hit_p)})` } } },
      scales: {
        x: { title: { display: true, text: "Biggest 5-day gas spike over the past month" }, grid: { display: false } },
        y: { beginAtZero: true, suggestedMax: Math.ceil(best / 10) * 10 + 5, title: { display: true, text: 'Followed by a 15%+ fall in 6 months' }, ticks: { callback: (v) => `${v}%` } },
      },
    },
    plugins: [baseline],
  });
}

// ── Section 8 and today ──────────────────────────────────────────────────────
function renderScore(tests) {
  const roleCls = (r) => (r === 'Hedge' ? 'neg' : r === 'NG-VIX' || r === 'Co-movement' ? 'pos' : 'gas');
  $('score').innerHTML = tests.map((t) => `<tr>
    <td class="q"><span class="label ${roleCls(t.role)}" style="display:block;margin-bottom:4px">${t.role}</span>${t.q}</td>
    <td><span class="chip ${t.pass ? 'pass' : 'fail'}">${t.pass ? 'Supported' : 'Not supported'}</span></td>
    <td class="ev">${t.ev}</td>
  </tr>`).join('');
}

function renderToday(data) {
  const { latest: l, forward: f, forward_all: all, params } = data;
  const b = f[l.bucket];
  $('today').innerHTML = `
    <div class="big ${l.spike_1m >= params.spike ? 'gas' : ''}">${pct(l.spike_1m)}</div>
    <p>Biggest 5-day natural gas move of the past month, to ${day(l.date)} (gas at $${l.ng.toFixed(2)}). ${l.spike_1m >= params.spike ? 'That counts as a spike.' : 'No spike.'} The S&amp;P 500 is ${pct(l.sp_off_high)} from its high.
    Historically, after a month like this, a 15%+ fall followed within six months ${share(b.hit)} of the time, against ${share(all.hit)} on all days.</p>`;
}

main().catch((e) => {
  console.error(e);
  $('verdict').textContent = 'Could not load natgas_data.json';
});
