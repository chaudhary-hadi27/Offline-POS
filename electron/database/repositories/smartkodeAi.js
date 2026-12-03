'use strict';

const { getDb } = require('../db');
const { getProfitAndLoss } = require('./reports');

function median(arr) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function pctChange(curr, prev) {
  const c = Number(curr) || 0;
  const p = Number(prev) || 0;
  if (p === 0) return c > 0 ? 100 : 0;
  return +(((c - p) / Math.abs(p)) * 100).toFixed(1);
}

function getAiDashboard({ startDate, endDate, prevStartDate, prevEndDate, lang = 'ur' } = {}) {
  const db = getDb();
  const now = new Date();
  const end = endDate || now.toISOString();
  const start = startDate || new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const spanMs = Math.max(86400000, new Date(end).getTime() - new Date(start).getTime());
  const pEnd = prevEndDate || start;
  const pStart = prevStartDate || new Date(new Date(start).getTime() - spanMs).toISOString();

  const currPnl = getProfitAndLoss({ startDate: start, endDate: end });
  const prevPnl = getProfitAndLoss({ startDate: pStart, endDate: pEnd });

  const currOrders = currPnl.orderCount || 0;
  const prevOrders = prevPnl.orderCount || 0;
  const currAov = currOrders > 0 ? +(currPnl.netRevenue / currOrders).toFixed(2) : 0;
  const prevAov = prevOrders > 0 ? +(prevPnl.netRevenue / prevOrders).toFixed(2) : 0;

  const currCustRow = db
    .prepare(
      `SELECT COUNT(DISTINCT customer_id) AS active_custs
       FROM orders
       WHERE deleted_at IS NULL AND status = 'COMPLETED' AND customer_id IS NOT NULL
         AND created_at >= @start AND created_at <= @end`
    )
    .get({ start, end });
  const prevCustRow = db
    .prepare(
      `SELECT COUNT(DISTINCT customer_id) AS active_custs
       FROM orders
       WHERE deleted_at IS NULL AND status = 'COMPLETED' AND customer_id IS NOT NULL
         AND created_at >= @pStart AND created_at <= @pEnd`
    )
    .get({ pStart, pEnd });

  const totalCustomersAll = db.prepare('SELECT COUNT(*) AS cnt FROM customers').get()?.cnt || 0;
  const currCusts = currCustRow?.active_custs || 0;
  const prevCusts = prevCustRow?.active_custs || 0;

  const salesGrowthPct = pctChange(currPnl.netRevenue, prevPnl.netRevenue);
  const profitGrowthPct = pctChange(currPnl.netProfit, prevPnl.netProfit);
  const customerGrowthPct = pctChange(currCusts, prevCusts);

  const dailyOrders = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS day,
              COUNT(*) AS orders,
              COALESCE(SUM(total - tax_amount - delivery_charge), 0) AS revenue,
              COUNT(DISTINCT customer_id) AS customers
       FROM orders
       WHERE deleted_at IS NULL AND status = 'COMPLETED'
         AND created_at >= @start AND created_at <= @end
       GROUP BY day
       ORDER BY day ASC`
    )
    .all({ start, end });

  const expByDay = new Map((currPnl.dailyExpenses || []).map((d) => [d.day, Number(d.expenses || 0)]));
  const cogsRatio = currPnl.netRevenue > 0 ? currPnl.cogs / currPnl.netRevenue : 0;
  const dailySeries = dailyOrders.map((d) => {
    const rev = +Number(d.revenue || 0).toFixed(2);
    const exp = +(expByDay.get(d.day) || 0).toFixed(2);
    const estProfit = +(rev * (1 - cogsRatio) - exp).toFixed(2);
    const aov = d.orders > 0 ? +(rev / d.orders).toFixed(2) : 0;
    return { day: d.day, orders: d.orders, revenue: rev, profit: estProfit, aov, customers: d.customers };
  });

  const productSales = db
    .prepare(
      `SELECT oi.item_name_snapshot AS name,
              COALESCE(i.category, 'Other') AS category,
              SUM(oi.quantity) AS qty,
              ROUND(SUM(oi.total_price), 2) AS revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       LEFT JOIN items i ON i.id = oi.item_id
       WHERE o.deleted_at IS NULL AND o.status = 'COMPLETED'
         AND o.created_at >= @start AND o.created_at <= @end
       GROUP BY oi.item_name_snapshot, i.category
       ORDER BY revenue DESC`
    )
    .all({ start, end });

  const categorySales = db
    .prepare(
      `SELECT COALESCE(i.category, 'Other') AS category,
              SUM(oi.quantity) AS qty,
              ROUND(SUM(oi.total_price), 2) AS revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       LEFT JOIN items i ON i.id = oi.item_id
       WHERE o.deleted_at IS NULL AND o.status = 'COMPLETED'
         AND o.created_at >= @start AND o.created_at <= @end
       GROUP BY i.category
       ORDER BY revenue DESC`
    )
    .all({ start, end });

  const peakHours = db
    .prepare(
      `SELECT CAST(strftime('%H', created_at, 'localtime') AS INTEGER) AS hour,
              COUNT(*) AS orders,
              ROUND(COALESCE(SUM(total - tax_amount - delivery_charge), 0), 2) AS revenue
       FROM orders
       WHERE deleted_at IS NULL AND status = 'COMPLETED'
         AND created_at >= @start AND created_at <= @end
       GROUP BY hour
       ORDER BY hour ASC`
    )
    .all({ start, end });

  // Customer insights (anonymized aggregates)
  const newCustomers =
    db
      .prepare('SELECT COUNT(*) AS cnt FROM customers WHERE created_at >= @start AND created_at <= @end')
      .get({ start, end })?.cnt || 0;
  const custAggs = db
    .prepare(
      `SELECT c.id,
              COUNT(CASE WHEN o.status = 'COMPLETED' AND o.deleted_at IS NULL THEN o.id END) AS order_count,
              COALESCE(SUM(CASE WHEN o.status = 'COMPLETED' AND o.deleted_at IS NULL THEN o.total END), 0) AS total_spent,
              MAX(CASE WHEN o.status = 'COMPLETED' AND o.deleted_at IS NULL THEN o.created_at END) AS last_order_at
       FROM customers c
       LEFT JOIN orders o ON o.customer_id = c.id
       GROUP BY c.id`
    )
    .all();

  const regularCount = custAggs.filter((c) => c.order_count >= 3).length;
  const highSpenderCount = custAggs.filter((c) => c.total_spent >= 5000).length;
  const cutoff14 = new Date(Date.now() - 14 * 86400000).toISOString();
  const decliningRegularCount = custAggs.filter(
    (c) => c.order_count >= 3 && (!c.last_order_at || c.last_order_at < cutoff14)
  ).length;
  const returningInPeriod = custAggs.filter((c) => c.order_count >= 2).length;
  const repeatRatePct = totalCustomersAll > 0 ? +((returningInPeriod / totalCustomersAll) * 100).toFixed(1) : 0;
  const avgCustomerSpend =
    custAggs.length > 0 ? +(custAggs.reduce((s, c) => s + Number(c.total_spent || 0), 0) / custAggs.length).toFixed(2) : 0;

  // Brand summary (from app_settings.restaurant_name; multi-brand ready)
  const restName =
    db.prepare("SELECT value FROM app_settings WHERE key = 'restaurant_name'").get()?.value || 'Main Restaurant';
  const brandPerformance = [
    {
      id: 'main',
      name: restName,
      sales: currPnl.netRevenue,
      profit: currPnl.netProfit,
      orders: currOrders,
      customers: currCusts,
      growthPct: salesGrowthPct,
    },
  ];

  // Data-backed Growth Opportunities
  const opportunities = buildGrowthOpportunities({
    db,
    currPnl,
    prevPnl,
    salesGrowthPct,
    profitGrowthPct,
    peakHours,
    productSales,
    decliningRegularCount,
    lang,
  });

  return {
    range: { startDate: start, endDate: end, prevStartDate: pStart, prevEndDate: pEnd },
    kpis: {
      totalSales: { value: currPnl.netRevenue, prev: prevPnl.netRevenue, changePct: salesGrowthPct },
      netProfit: { value: currPnl.netProfit, prev: prevPnl.netProfit, changePct: profitGrowthPct },
      totalOrders: { value: currOrders, prev: prevOrders, changePct: pctChange(currOrders, prevOrders) },
      avgOrderValue: { value: currAov, prev: prevAov, changePct: pctChange(currAov, prevAov) },
      totalCustomers: { value: totalCustomersAll, activeInPeriod: currCusts, prev: prevCusts, changePct: customerGrowthPct },
      salesGrowth: { value: salesGrowthPct, prev: prevPnl.netRevenue, curr: currPnl.netRevenue },
      profitGrowth: { value: profitGrowthPct, prev: prevPnl.netProfit, curr: currPnl.netProfit },
      customerGrowth: { value: customerGrowthPct, prev: prevCusts, curr: currCusts },
    },
    charts: {
      dailySeries,
      topProducts: productSales.slice(0, 8),
      lowProducts: [...productSales].reverse().slice(0, 5),
      categorySales: categorySales.slice(0, 8),
      peakHours,
      brandPerformance,
    },
    customerInsights: {
      totalCustomers: totalCustomersAll,
      newCustomers,
      returningCustomers: returningInPeriod,
      regularCount,
      highSpenderCount,
      decliningRegularCount,
      repeatRatePct,
      avgCustomerSpend,
    },
    opportunities,
    pnlSummary: currPnl,
  };
}

function buildGrowthOpportunities({ db, currPnl, prevPnl, salesGrowthPct, profitGrowthPct, peakHours, productSales, decliningRegularCount, lang }) {
  const ur = lang !== 'en';
  const ops = [];

  if (decliningRegularCount > 0) {
    ops.push({
      id: 'declining_regulars',
      priority: 'high',
      title: ur ? `${decliningRegularCount} Regular Customers Kam Aa Rahe Hain` : `${decliningRegularCount} Regular Customers Slowing Down`,
      what: ur
        ? `${decliningRegularCount} regular customers ne pichlay 14 dinon se koi order nahi kiya.`
        : `${decliningRegularCount} regular customers have not ordered in the last 14 days.`,
      why: ur
        ? 'Purane regular customers ko wapas lana naye customers laane se aasan aur sasta hota hai.'
        : 'Retaining existing regulars is faster and cheaper than acquiring new customers.',
      action: ur
        ? 'Customers page par "Kam Aanay Walay Regular" filter khol kar "Send All" se custom WhatsApp offer bhejein.'
        : 'Open Customers > Declining Regulars and send a personalized WhatsApp deal.',
      benefit: ur ? `Har wapas aanay wala customer Rs. 500–1,500 per visit la sakta hai.` : 'Each returning regular adds repeat order revenue.',
      route: 'customers',
    });
  }

  const lowStock = db
    .prepare('SELECT COUNT(*) AS cnt FROM inventory_items WHERE is_active = 1 AND low_stock_threshold > 0 AND current_qty <= low_stock_threshold')
    .get()?.cnt || 0;
  if (lowStock > 0) {
    ops.push({
      id: 'low_stock',
      priority: 'high',
      title: ur ? `${lowStock} Stock Items Khatam Hone Walay Hain` : `${lowStock} Stock Items Running Low`,
      what: ur ? `Inventory mein ${lowStock} items apne minimum level se neeche aa chuke hain.` : `${lowStock} inventory items are at or below low-stock threshold.`,
      why: ur ? 'Weekend ya rush hours par item khatam hone se direct sales ka nuksan hota hai.' : 'Stockouts during rush hours cause lost orders.',
      action: ur ? 'Stock page par ja kar low-stock items ka purchase order record karein.' : 'Restock low-alert items from the Stock module.',
      benefit: ur ? 'Rush hours mein lost sales bachai ja sakti hain.' : 'Prevents lost sales during peak demand.',
      route: 'inventory',
    });
  }

  if (peakHours.length >= 2) {
    const sorted = [...peakHours].sort((a, b) => b.revenue - a.revenue);
    const best = sorted[0];
    const slow = sorted[sorted.length - 1];
    ops.push({
      id: 'peak_hours',
      priority: 'medium',
      title: ur ? `Rush Hour ${best.hour}:00 aur Slow Hour ${slow.hour}:00` : `Peak at ${best.hour}:00 vs Slow at ${slow.hour}:00`,
      what: ur
        ? `Sab se zyada sales ${best.hour}:00 baje (Rs. ${Math.round(best.revenue).toLocaleString('en-PK')}) aur sab se kam ${slow.hour}:00 baje ho rahi hain.`
        : `Highest revenue is at ${best.hour}:00 (Rs. ${Math.round(best.revenue).toLocaleString('en-PK')}) and lowest at ${slow.hour}:00.`,
      why: ur ? 'Slow hours mein kitchen aur staff free hota hai; happy-hour deal se extra orders aa sakte hain.' : 'Slow hours have idle kitchen capacity.',
      action: ur ? `${slow.hour}:00–${(slow.hour + 2) % 24}:00 ke liye lunch/tea combo deal lagayein.` : `Run a combo offer around ${slow.hour}:00.`,
      benefit: ur ? 'Slow hours mein 10–20% extra orders ka imkan.' : 'Potential 10–20% lift during off-peak hours.',
      route: 'whatsapp-deals',
    });
  }

  if (currPnl.netRevenue > 0 && currPnl.totalExpenses > currPnl.netRevenue * 0.35) {
    const ratio = Math.round((currPnl.totalExpenses / currPnl.netRevenue) * 100);
    ops.push({
      id: 'expense_ratio',
      priority: 'high',
      title: ur ? `Expenses Sales Ka ${ratio}% Hain` : `Operating Expenses Are ${ratio}% of Sales`,
      what: ur ? `Is period mein kharchay (Rs. ${Math.round(currPnl.totalExpenses).toLocaleString('en-PK')}) sales ka ${ratio}% hain.` : `Expenses are ${ratio}% of net revenue.`,
      why: ur ? 'Zyada kharchon ki wajah se sales hone ke bawajood net profit kam reh jata hai.' : 'High expense ratio squeezes net profit margin.',
      action: ur ? 'Expenses & Credit page par sab se bari categories (bijli, fuel, rent) check karein.' : 'Review top expense categories in Expenses & Credit.',
      benefit: ur ? '10% expense control se seedha net profit barhega.' : 'Cutting 10% overhead directly boosts net profit.',
      route: 'expenses',
    });
  }

  if (productSales.length >= 2) {
    const top = productSales[0];
    ops.push({
      id: 'top_product',
      priority: 'medium',
      title: ur ? `Best Seller: ${top.name}` : `Top Performer: ${top.name}`,
      what: ur ? `${top.name} ne ${top.qty} units aur Rs. ${Math.round(top.revenue).toLocaleString('en-PK')} sales di hain.` : `${top.name} generated Rs. ${Math.round(top.revenue).toLocaleString('en-PK')}.`,
      why: ur ? 'Best sellers ko combos aur add-ons ke saath promote karne se average bill barhta hai.' : 'Bundling top sellers increases average order value.',
      action: ur ? `${top.name} ke saath cold drink ya fries ka combo menu mein add karein.` : `Create a value combo featuring ${top.name}.`,
      benefit: ur ? 'Average Order Value (AOV) mein Rs. 100–250 ka izafa mumkin hai.' : 'Can raise Average Order Value.',
      route: 'menu-setup',
    });
  }

  if (ops.length === 0) {
    ops.push({
      id: 'keep_recording',
      priority: 'low',
      title: ur ? 'Zyada Data Record Karein' : 'Record More Daily Orders',
      what: ur ? `Abhi tak ${currPnl.orderCount || 0} orders aur ${salesGrowthPct}% sales growth record hui hai.` : `${currPnl.orderCount || 0} orders recorded so far.`,
      why: ur ? 'Jitna zyada daily sales aur stock data hoga, SmartKode AI utni behtar predictions dega.' : 'More daily history improves forecast accuracy.',
      action: ur ? 'Rozana ke tamam orders, kharchay aur stock purchases POS mein enter karein.' : 'Keep recording daily orders, expenses, and purchases.',
      benefit: ur ? 'Behtar trend aur profit analysis.' : 'Sharper trend and profit insights.',
      route: 'new-order',
    });
  }

  return ops;
}

/**
 * Deterministic Mathematical Prediction Engine (no AI hallucination).
 * Combines weighted moving average, median daily sales, day-of-week seasonality,
 * and historical gross margin.
 */
function runPrediction({
  horizonDays = 30,
  extraCustomersPerDay = 0,
  customAvgSpend = null,
  foodCostReductionPct = 0,
  lang = 'ur',
} = {}) {
  const db = getDb();
  const ur = lang !== 'en';
  const daysBack = 60;
  const start60 = new Date(Date.now() - daysBack * 86400000).toISOString();
  const nowIso = new Date().toISOString();

  const dailyRows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS day,
              CAST(strftime('%w', created_at, 'localtime') AS INTEGER) AS dow,
              COUNT(*) AS orders,
              COALESCE(SUM(total - tax_amount - delivery_charge), 0) AS revenue
       FROM orders
       WHERE deleted_at IS NULL AND status = 'COMPLETED'
         AND created_at >= @start60
       GROUP BY day
       ORDER BY day ASC`
    )
    .all({ start60 });

  const pnl60 = getProfitAndLoss({ startDate: start60, endDate: nowIso });
  const activeDays = Math.max(1, dailyRows.length);
  const revenues = dailyRows.map((r) => Number(r.revenue || 0));
  const avgDailySales = revenues.length ? revenues.reduce((s, v) => s + v, 0) / revenues.length : 0;
  const medianDailySales = median(revenues);

  // Weighted moving average: recent 14 days weighted 60%, overall median/mean 40%
  const recent14 = revenues.slice(-14);
  const recentAvg = recent14.length ? recent14.reduce((s, v) => s + v, 0) / recent14.length : avgDailySales;
  const baselineDailySales = +(0.5 * recentAvg + 0.3 * medianDailySales + 0.2 * avgDailySales).toFixed(2);

  const totalOrders60 = dailyRows.reduce((s, r) => s + Number(r.orders || 0), 0);
  const avgOrdersPerDay = +(totalOrders60 / activeDays).toFixed(2);
  const historicalAov = totalOrders60 > 0 ? +(pnl60.netRevenue / totalOrders60).toFixed(2) : 500;
  const effectiveSpend = customAvgSpend !== null && customAvgSpend !== '' && Number(customAvgSpend) > 0 ? Number(customAvgSpend) : historicalAov;

  const grossMarginRatio = pnl60.netRevenue > 0 ? Math.max(0.05, Math.min(0.95, pnl60.grossProfit / pnl60.netRevenue)) : 0.35;
  const dailyOpExp = +(pnl60.totalExpenses / Math.max(1, daysBack)).toFixed(2);

  // Day-of-week multipliers
  const dowTotals = Array.from({ length: 7 }, () => ({ sum: 0, cnt: 0 }));
  for (const r of dailyRows) {
    dowTotals[r.dow].sum += Number(r.revenue || 0);
    dowTotals[r.dow].cnt += 1;
  }
  const dowMultipliers = dowTotals.map((d) => {
    if (!d.cnt || avgDailySales <= 0) return 1;
    const raw = d.sum / d.cnt / avgDailySales;
    return +Math.max(0.6, Math.min(1.5, raw)).toFixed(2);
  });

  const hDays = Math.max(1, Math.min(365, Math.round(Number(horizonDays) || 30)));
  const extraCust = Math.max(0, Number(extraCustomersPerDay) || 0);
  const costRed = Math.max(0, Math.min(50, Number(foodCostReductionPct) || 0)) / 100;
  const adjustedMargin = Math.min(0.95, grossMarginRatio + (1 - grossMarginRatio) * costRed);

  // Build daily forecast series
  const forecastSeries = [];
  let baseExpectedSales = 0;
  let scenarioExpectedSales = 0;
  const spendBoostDaily = extraCust === 0 && customAvgSpend ? avgOrdersPerDay * (effectiveSpend - historicalAov) : 0;
  const extraCustDaily = extraCust * effectiveSpend;

  for (let i = 1; i <= hDays; i++) {
    const dt = new Date(Date.now() + i * 86400000);
    const dow = dt.getDay();
    const mult = dowMultipliers[dow] || 1;
    const dayBase = +(baselineDailySales * mult).toFixed(2);
    const dayScenario = +Math.max(0, dayBase + extraCustDaily + spendBoostDaily).toFixed(2);
    baseExpectedSales += dayBase;
    scenarioExpectedSales += dayScenario;
    if (i <= 30) {
      forecastSeries.push({
        day: dt.toISOString().slice(0, 10),
        baseline: dayBase,
        scenario: dayScenario,
      });
    }
  }

  baseExpectedSales = +baseExpectedSales.toFixed(2);
  scenarioExpectedSales = +scenarioExpectedSales.toFixed(2);
  const baseExpectedProfit = +(baseExpectedSales * grossMarginRatio - dailyOpExp * hDays).toFixed(2);
  const scenarioExpectedProfit = +(scenarioExpectedSales * adjustedMargin - dailyOpExp * hDays).toFixed(2);
  const additionalDailySales = +(extraCustDaily + spendBoostDaily).toFixed(2);
  const additionalPeriodSales = +(scenarioExpectedSales - baseExpectedSales).toFixed(2);

  // Quick Scenario Comparisons for 30 days
  const scenarios30 = [
    {
      name: ur ? 'Current Pace' : 'Current Pace',
      sales: +(baselineDailySales * 30).toFixed(2),
      profit: +(baselineDailySales * 30 * grossMarginRatio - dailyOpExp * 30).toFixed(2),
    },
    {
      name: ur ? '+10% Customers' : '+10% Customers',
      sales: +(baselineDailySales * 1.1 * 30).toFixed(2),
      profit: +(baselineDailySales * 1.1 * 30 * grossMarginRatio - dailyOpExp * 30).toFixed(2),
    },
    {
      name: ur ? '+20% Customers' : '+20% Customers',
      sales: +(baselineDailySales * 1.2 * 30).toFixed(2),
      profit: +(baselineDailySales * 1.2 * 30 * grossMarginRatio - dailyOpExp * 30).toFixed(2),
    },
    {
      name: ur ? '+30% Avg Spend' : '+30% Avg Spend',
      sales: +(baselineDailySales * 1.3 * 30).toFixed(2),
      profit: +(baselineDailySales * 1.3 * 30 * grossMarginRatio - dailyOpExp * 30).toFixed(2),
    },
    {
      name: ur ? '-10% Food Cost' : '-10% Food Cost',
      sales: +(baselineDailySales * 30).toFixed(2),
      profit: +(baselineDailySales * 30 * Math.min(0.95, grossMarginRatio + (1 - grossMarginRatio) * 0.1) - dailyOpExp * 30).toFixed(2),
    },
  ];

  const insufficientData = dailyRows.length < 7;
  const explanation = ur
    ? `Pichlay ${dailyRows.length} dinon ke data (median Rs. ${Math.round(medianDailySales).toLocaleString('en-PK')}/day aur average bill Rs. ${Math.round(historicalAov).toLocaleString('en-PK')}) ke mutabiq aglay ${hDays} dinon mein expected sales Rs. ${Math.round(scenarioExpectedSales).toLocaleString('en-PK')} aur estimated profit Rs. ${Math.round(scenarioExpectedProfit).toLocaleString('en-PK')} ho sakta hai.${
        extraCust > 0
          ? ` Agar rozana ${extraCust} extra customers Rs. ${Math.round(effectiveSpend).toLocaleString('en-PK')} spend karein, to rozana Rs. ${Math.round(additionalDailySales).toLocaleString('en-PK')} aur ${hDays} dinon mein Rs. ${Math.round(additionalPeriodSales).toLocaleString('en-PK')} ka izafa mumkin hai.`
          : ''
      } (Ye andaza pichlay data par mabni hai, guaranteed natija nahi.)`
    : `Based on ${dailyRows.length} active days (median Rs. ${Math.round(medianDailySales).toLocaleString('en-PK')}/day, avg bill Rs. ${Math.round(historicalAov).toLocaleString('en-PK')}), expected sales over the next ${hDays} days are Rs. ${Math.round(scenarioExpectedSales).toLocaleString('en-PK')} with estimated profit Rs. ${Math.round(scenarioExpectedProfit).toLocaleString('en-PK')}. (Scenario estimate, not guaranteed.)`;

  return {
    horizonDays: hDays,
    insufficientData,
    activeHistoryDays: dailyRows.length,
    assumptions: {
      avgDailySales: +avgDailySales.toFixed(2),
      medianDailySales: +medianDailySales.toFixed(2),
      baselineDailySales,
      avgOrdersPerDay,
      historicalAov,
      effectiveSpend,
      grossMarginPct: +(grossMarginRatio * 100).toFixed(1),
      dailyOperatingExpense: dailyOpExp,
    },
    baseline: {
      expectedSales: baseExpectedSales,
      expectedProfit: baseExpectedProfit,
      expectedOrders: Math.round(avgOrdersPerDay * hDays),
    },
    scenario: {
      expectedSales: scenarioExpectedSales,
      expectedProfit: scenarioExpectedProfit,
      additionalDailySales,
      additionalPeriodSales,
    },
    forecastSeries,
    scenarios30,
    explanation,
  };
}

function listGoals() {
  const db = getDb();
  const goals = db.prepare('SELECT * FROM ai_business_goals ORDER BY id DESC').all();
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
  const pnl = getProfitAndLoss({ startDate: monthStart, endDate: now.toISOString() });
  const totalCustomers = db.prepare('SELECT COUNT(*) AS cnt FROM customers').get()?.cnt || 0;
  const aov = pnl.orderCount > 0 ? +(pnl.netRevenue / pnl.orderCount).toFixed(2) : 0;

  const currentMap = {
    sales: pnl.netRevenue,
    profit: pnl.netProfit,
    orders: pnl.orderCount,
    customers: totalCustomers,
    aov,
  };

  return goals.map((g) => {
    const current = Number(currentMap[g.metric] || 0);
    const target = Number(g.target_value || 1);
    const progressPct = Math.max(0, Math.min(100, +((current / target) * 100).toFixed(1)));
    const remaining = Math.max(0, +(target - current).toFixed(2));
    return { ...g, currentValue: current, progressPct, remaining };
  });
}

function saveGoal({ id = null, title, metric = 'sales', targetValue, baselineValue = 0, deadline = null }) {
  const db = getDb();
  const cleanTitle = String(title || '').trim();
  const target = Number(targetValue) || 0;
  if (!cleanTitle) throw new Error('Goal title is required.');
  if (target <= 0) throw new Error('Target value must be greater than zero.');
  if (!['sales', 'profit', 'orders', 'customers', 'aov'].includes(metric)) throw new Error('Invalid goal metric.');

  if (id) {
    db.prepare('UPDATE ai_business_goals SET title = ?, metric = ?, target_value = ?, deadline = ? WHERE id = ?').run(
      cleanTitle,
      metric,
      target,
      deadline || null,
      id
    );
  } else {
    db.prepare('INSERT INTO ai_business_goals (title, metric, target_value, baseline_value, deadline) VALUES (?, ?, ?, ?, ?)').run(
      cleanTitle,
      metric,
      target,
      Number(baselineValue) || 0,
      deadline || null
    );
  }
  return listGoals();
}

function deleteGoal(id) {
  const db = getDb();
  db.prepare('DELETE FROM ai_business_goals WHERE id = ?').run(id);
  return { deleted: true };
}

module.exports = {
  getAiDashboard,
  runPrediction,
  listGoals,
  saveGoal,
  deleteGoal,
};
