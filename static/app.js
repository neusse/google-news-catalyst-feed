const state = {
  articles: [],
  selectedDates: new Set(),
  dateKeys: [],
  query: "",
  startDate: "",
  endDate: "",
  counts: {},
  customDateSelection: false,
};

const els = {
  form: document.querySelector("#searchForm"),
  query: document.querySelector("#queryInput"),
  endDate: document.querySelector("#endDateInput"),
  feedUrl: document.querySelector("#feedUrl"),
  datePicker: document.querySelector("#datePicker"),
  rangeText: document.querySelector("#rangeText"),
  prevWindow: document.querySelector("#prevWindow"),
  nextWindow: document.querySelector("#nextWindow"),
  refresh: document.querySelector("#topRefreshButton"),
  sort: document.querySelector("#sortSelect"),
  filter: document.querySelector("#filterInput"),
  sourceSelect: document.querySelector("#sourceSelect"),
  tickerSelect: document.querySelector("#tickerSelect"),
  categorySelect: document.querySelector("#categorySelect"),
  groupToggle: document.querySelector("#groupToggle"),
  duplicateToggle: document.querySelector("#duplicateToggle"),
  clearFilters: document.querySelector("#clearFilters"),
  message: document.querySelector("#message"),
  articleList: document.querySelector("#articleList"),
  resultTitle: document.querySelector("#resultTitle"),
  resultSummary: document.querySelector("#resultSummary"),
  metricTotal: document.querySelector("#metricTotal"),
  metricVisible: document.querySelector("#metricVisible"),
  metricSources: document.querySelector("#metricSources"),
  sourceList: document.querySelector("#sourceList"),
  entityList: document.querySelector("#entityList"),
  statusCount: document.querySelector("#statusCount"),
  statusCoverage: document.querySelector("#statusCoverage"),
  statusUpdated: document.querySelector("#statusUpdated"),
};

function toDateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateKeyOffset(endDateValue, offset) {
  const [year, month, day] = endDateValue.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + offset);
  return toDateInputValue(date);
}

function formatDayLabel(dateKey) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(date);
}

function formatTime(isoValue) {
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Los_Angeles",
  }).format(new Date(isoValue));
}

function setMessage(text, type = "") {
  els.message.textContent = text;
  els.message.className = `message ${type}`.trim();
}

function backendHelpMessage(error) {
  const locationHint =
    window.location.protocol === "file:"
      ? " The page is open from a local file."
      : ` The page is running from ${window.location.origin}.`;
  return [
    "Cannot reach the local RSS API.",
    "Start the Python server with start.ps1 and open http://127.0.0.1:8765.",
    "This app cannot run search from a static file or GitHub Pages because browsers block direct Google News RSS requests with CORS.",
    locationHint,
    error?.message ? ` Browser error: ${error.message}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function updateDateWindow(endDateValue) {
  state.endDate = endDateValue;
  state.startDate = dateKeyOffset(endDateValue, -13);
  state.dateKeys = Array.from({ length: 14 }, (_, index) => dateKeyOffset(endDateValue, index - 13));
  state.selectedDates = new Set(state.dateKeys);
  state.customDateSelection = false;
  els.rangeText.textContent = `${formatDayLabel(state.startDate)} through ${formatDayLabel(state.endDate)}`;
}

function renderDatePicker(counts = {}) {
  els.datePicker.innerHTML = state.dateKeys
    .map((dateKey) => {
      const active = state.customDateSelection && state.selectedDates.has(dateKey) ? "active" : "";
      const count = counts[dateKey] ?? 0;
      return `
        <button class="date-tile ${active}" type="button" data-date="${dateKey}" role="option" aria-selected="${active ? "true" : "false"}">
          <time datetime="${dateKey}">${formatDayLabel(dateKey)}</time>
          <strong>${count}</strong>
          <span>${count === 1 ? "article" : "articles"}</span>
        </button>
      `;
    })
    .join("");
}

function visibleArticles() {
  const filter = els.filter.value.trim().toLowerCase();
  const source = els.sourceSelect.value;
  const ticker = els.tickerSelect.value;
  const category = els.categorySelect.value;
  let sorted = state.articles.filter((article) => {
    const inDate = state.selectedDates.has(article.publishedDatePt);
    if (!inDate) return false;
    if (source && article.source !== source) return false;
    if (ticker && !(article.tickers ?? []).includes(ticker)) return false;
    if (category && classifyArticle(article) !== category) return false;
    if (!filter) return true;
    const haystack = [
      article.title,
      article.description,
      article.source,
      ...(article.tickers ?? []),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(filter);
  });
  if (!els.duplicateToggle.checked) {
    const seen = new Set();
    sorted = sorted.filter((article) => {
      const key = `${article.title.toLowerCase()}|${article.source}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (els.sort.value === "oldest") {
    sorted.sort((a, b) => a.publishedAtUtc.localeCompare(b.publishedAtUtc));
  } else if (els.sort.value === "source") {
    sorted.sort((a, b) => (a.source || "").localeCompare(b.source || "") || b.publishedAtUtc.localeCompare(a.publishedAtUtc));
  } else if (els.groupToggle.checked && els.sort.value !== "newest") {
    sorted.sort((a, b) => {
      const left = a.tickers?.[0] || "ZZZ";
      const right = b.tickers?.[0] || "ZZZ";
      return left.localeCompare(right) || b.publishedAtUtc.localeCompare(a.publishedAtUtc);
    });
  } else {
    sorted.sort((a, b) => b.publishedAtUtc.localeCompare(a.publishedAtUtc));
  }
  return sorted;
}

function summarizeSources(articles) {
  const counts = new Map();
  for (const article of articles) {
    const source = article.source || "Unknown source";
    counts.set(source, (counts.get(source) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function countsByDate() {
  return state.articles.reduce((counts, article) => {
    counts[article.publishedDatePt] = (counts[article.publishedDatePt] ?? 0) + 1;
    return counts;
  }, {});
}

function classifyArticle(article) {
  const text = `${article.title} ${article.description}`.toLowerCase();
  if (/(earnings|guidance|outlook|revenue|profit|eps|quarter)/.test(text)) return "earnings";
  if (/(upgrade|downgrade|price target|initiates|analyst|rating)/.test(text)) return "analyst";
  if (/(partner|partnership|deal|acquire|acquisition|merger|buyout|stake)/.test(text)) return "deal";
  if (/(sec|fda|lawsuit|probe|investigation|regulator|antitrust|tariff)/.test(text)) return "legal";
  return "";
}

function uniqueTickers(articles) {
  return [...new Set(articles.flatMap((article) => article.tickers ?? []))].sort();
}

function renderFilterOptions() {
  const sources = summarizeSources(state.articles).map(([source]) => source);
  const currentSource = els.sourceSelect.value;
  els.sourceSelect.innerHTML = `<option value="">All sources</option>${sources
    .map((source) => `<option value="${escapeHtml(source)}">${escapeHtml(source)}</option>`)
    .join("")}`;
  els.sourceSelect.value = sources.includes(currentSource) ? currentSource : "";

  const tickers = uniqueTickers(state.articles);
  const currentTicker = els.tickerSelect.value;
  els.tickerSelect.innerHTML = `<option value="">All</option>${tickers
    .map((ticker) => `<option value="${escapeHtml(ticker)}">${escapeHtml(ticker)}</option>`)
    .join("")}`;
  els.tickerSelect.value = tickers.includes(currentTicker) ? currentTicker : "";
}

function renderTopEntities(articles) {
  const counts = new Map();
  for (const article of articles) {
    for (const ticker of article.tickers ?? []) {
      counts.set(ticker, (counts.get(ticker) ?? 0) + 1);
    }
  }
  const rows = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 7);
  const max = rows[0]?.[1] ?? 1;
  els.entityList.innerHTML = rows.length
    ? rows
        .map(
          ([ticker, count]) => `
            <div class="entity-row">
              <span>${escapeHtml(ticker)}</span>
              <b style="--w:${Math.max(8, Math.round((count / max) * 100))}%"></b>
              <strong>${count}</strong>
            </div>
          `,
        )
        .join("")
    : "No entities loaded.";
}

function renderArticles() {
  const articles = visibleArticles();
  const sources = summarizeSources(state.articles);
  const tickers = uniqueTickers(articles);
  els.metricTotal.textContent = String(state.articles.length);
  els.metricVisible.textContent = String(tickers.length);
  els.metricSources.textContent = String(sources.length);
  els.resultTitle.textContent = state.query ? `Articles for "${state.query}"` : "Articles";
  els.resultSummary.textContent = state.query
    ? `${articles.length} visible from ${state.articles.length} RSS items`
    : "Enter search terms to load Google News RSS results.";
  els.statusCount.textContent = `${state.articles.length.toLocaleString()} articles`;
  els.statusCoverage.textContent = `Coverage: ${state.startDate || "--"} - ${state.endDate || "--"}`;
  els.statusUpdated.textContent = `Updated: ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  renderTopEntities(state.articles);

  els.sourceList.innerHTML = sources.length
    ? sources
        .slice(0, 8)
        .map(
          ([source, count]) => `
            <div class="source-row">
              <span>${escapeHtml(source)}</span>
              <strong>${count}</strong>
            </div>
          `,
        )
        .join("")
    : "No sources loaded.";

  if (!articles.length) {
    els.articleList.innerHTML = `
      <article class="article-card">
        <h3>No articles match the current date/filter selection.</h3>
        <p>Try selecting more dates, clearing the filter, or broadening the search terms.</p>
      </article>
    `;
    return;
  }

  els.articleList.innerHTML = articles
    .map((article) => {
      const tickers = article.tickers?.length
        ? article.tickers.map((ticker) => `<span class="ticker">${escapeHtml(ticker)}</span>`).join("")
        : `<span class="ticker">No ticker</span>`;
      const resolution =
        article.sourceResolution === "resolved"
          ? "Resolved source"
          : "Google News link fallback";
      return `
        <article class="article-card">
          <div class="article-time">
            <strong>${escapeHtml(formatTime(article.publishedAtUtc))}</strong>
            <span>${escapeHtml(formatDayLabel(article.publishedDatePt))}</span>
          </div>
          <div class="article-main">
            <div class="article-meta">
              <strong>${escapeHtml(article.source || "Unknown source")}</strong>
              <span>${escapeHtml(resolution)}</span>
            </div>
            <h3>${escapeHtml(article.title)}</h3>
            <p>${escapeHtml(article.description || "No RSS description provided.")}</p>
          </div>
          <div class="article-action">
            <div class="ticker-row">${tickers}</div>
            <a class="source-link" href="${escapeHtml(article.sourceArticleUrl)}" target="_blank" rel="noreferrer">
              Source article
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 17 17 7m0 0H9m8 0v8" />
              </svg>
            </a>
          </div>
        </article>
      `;
    })
    .join("");
}

async function runSearch() {
  const query = els.query.value.trim();
  if (!query) {
    setMessage("Search terms are required.", "error");
    return;
  }

  updateDateWindow(els.endDate.value);
  renderDatePicker();
  renderArticles();

  state.query = query;
  const params = new URLSearchParams({
    q: query,
    start: state.startDate,
    end: state.endDate,
  });
  els.feedUrl.textContent = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}`;
  setMessage("Loading Google News RSS metadata...", "loading");

  try {
    const response = await fetch(`/api/search?${params.toString()}`);
    const text = await response.text();
    let payload = {};
    try {
      payload = text ? JSON.parse(text) : {};
    } catch (error) {
      throw new Error(`Local API returned a non-JSON response. Open the app through http://127.0.0.1:8765. Response started with: ${text.slice(0, 80)}`);
    }
    if (!response.ok) {
      throw new Error(payload.error || "Search failed.");
    }
    state.articles = payload.articles;
    state.counts = payload.countsByDate;
    renderFilterOptions();
    renderDatePicker(payload.countsByDate);
    renderArticles();
    setMessage(
      `Loaded ${payload.meta.count} RSS items in ${payload.meta.elapsedMs} ms. Descriptions are RSS metadata only.`,
      "",
    );
  } catch (error) {
    state.articles = [];
    renderDatePicker();
    renderArticles();
    const message = error instanceof TypeError ? backendHelpMessage(error) : error.message;
    setMessage(message, "error");
  }
}

function bindEvents() {
  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    runSearch();
  });

  els.refresh.addEventListener("click", () => runSearch());
  els.sort.addEventListener("change", () => renderArticles());

  els.endDate.addEventListener("change", () => {
    updateDateWindow(els.endDate.value);
    renderDatePicker();
    renderArticles();
  });

  els.prevWindow.addEventListener("click", () => {
    els.endDate.value = dateKeyOffset(state.endDate, -14);
    updateDateWindow(els.endDate.value);
    runSearch();
  });

  els.nextWindow.addEventListener("click", () => {
    els.endDate.value = dateKeyOffset(state.endDate, 14);
    updateDateWindow(els.endDate.value);
    runSearch();
  });

  els.datePicker.addEventListener("click", (event) => {
    const button = event.target.closest("[data-date]");
    if (!button) return;
    const dateKey = button.dataset.date;
    if (!state.customDateSelection) {
      state.customDateSelection = true;
      state.selectedDates = new Set([dateKey]);
    } else if (state.selectedDates.has(dateKey)) {
      state.selectedDates.delete(dateKey);
    } else {
      state.selectedDates.add(dateKey);
    }
    if (!state.selectedDates.size) {
      state.customDateSelection = false;
      state.selectedDates = new Set(state.dateKeys);
    }
    renderDatePicker(state.counts);
    renderArticles();
  });

  els.filter.addEventListener("input", () => renderArticles());
  els.sourceSelect.addEventListener("change", () => renderArticles());
  els.tickerSelect.addEventListener("change", () => renderArticles());
  els.categorySelect.addEventListener("change", () => renderArticles());
  els.groupToggle.addEventListener("change", () => renderArticles());
  els.duplicateToggle.addEventListener("change", () => renderArticles());
  els.clearFilters.addEventListener("click", () => {
    els.filter.value = "";
    els.sourceSelect.value = "";
    els.tickerSelect.value = "";
    els.categorySelect.value = "";
    els.groupToggle.checked = true;
    els.duplicateToggle.checked = false;
    state.customDateSelection = false;
    state.selectedDates = new Set(state.dateKeys);
    renderDatePicker(state.counts);
    renderArticles();
  });
}

function init() {
  els.endDate.value = toDateInputValue(new Date());
  updateDateWindow(els.endDate.value);
  renderDatePicker();
  bindEvents();
}

init();
