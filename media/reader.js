// The reader page. The extension sends each chapter as a message; this puts it on the page, follows links by
// asking the extension to navigate (so back and forward work), keeps the outline in step with the scroll
// position, and runs the search box.
// @ts-check
(function () {
    // @ts-ignore
    const vscode = acquireVsCodeApi();
    const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));

    const content = $("content");
    const scroller = $("scroller");
    const outline = $("outline");
    const footer = $("footer");
    const back = /** @type {HTMLButtonElement} */ ($("back"));
    const forward = /** @type {HTMLButtonElement} */ ($("forward"));
    const chapters = /** @type {HTMLSelectElement} */ ($("chapters"));
    const search = /** @type {HTMLInputElement} */ ($("search"));
    const results = $("results");

    /** @type {{ target?: any, scroll?: number, outline?: boolean }} */
    let state = vscode.getState() || {};
    let current = /** @type {any} */ (undefined);

    if (state.outline === false)
        document.body.classList.add("no-outline");

    // ---- messages from the extension ----

    window.addEventListener("message", event => {
        const m = event.data;
        switch (m.type) {
            case "page":
                showPage(m);
                break;
            case "scrollTo":
                setNav(m);
                current && (current.target = m.target);
                saveState({ target: m.target });
                place(m.anchor, m.scroll);
                break;
            case "results":
                if (m.text === search.value)
                    showResults(m.results);
                break;
        }
    });

    function showPage(m) {
        current = m;
        setNav(m);
        content.innerHTML = m.html;
        fixPage();
        buildOutline(m.outline);
        buildChapters(m);
        buildFooter(m);
        saveState({ target: m.target });
        // images load after this, so place once now and again when they have
        place(m.target.anchor, m.scroll);
        const all = [...content.querySelectorAll("img")];
        const images = all.filter(i => !i.complete);
        const done = () => {
            if (m.target.anchor || m.scroll)
                place(m.target.anchor, m.scroll);
            report(m, all);
        };
        if (images.length) {
            let left = images.length;
            const again = () => { if (--left === 0) done(); };
            images.forEach(i => { i.addEventListener("load", again, { once: true }); i.addEventListener("error", again, { once: true }); });
        } else
            done();
    }

    /** Tells the extension what's on the page, for its log: images that didn't load point to a problem. */
    function report(m, images) {
        if (current !== m)
            return;
        vscode.postMessage({
            type: "rendered",
            chapter: m.target.chapter,
            anchor: m.target.anchor,
            anchorFound: !m.target.anchor || !!findAnchor(m.target.anchor),
            headings: content.querySelectorAll("h1, h2, h3, h4, h5, h6").length,
            images: images.length,
            broken: images.filter(i => i.complete && i.naturalWidth === 0).map(i => i.getAttribute("src")),
        });
    }

    function setNav(m) {
        back.disabled = !m.canBack;
        forward.disabled = !m.canForward;
    }

    /** Goes to an anchor, or a saved scroll position, or the top. */
    function place(anchor, scroll) {
        if (typeof scroll === "number") {
            scroller.scrollTop = scroll;
        } else if (anchor) {
            const el = findAnchor(anchor);
            if (el) {
                el.scrollIntoView({ block: "start" });
                el.classList.remove("flash");
                void el.offsetWidth;
                el.classList.add("flash");
            } else
                scroller.scrollTop = 0;
        } else
            scroller.scrollTop = 0;
        updateOutline();
    }

    function findAnchor(anchor) {
        return document.getElementById(anchor)
            || content.querySelector(`[name="${CSS.escape(anchor)}"]`)
            || document.getElementById(anchor.toLowerCase());
    }

    /** Tidies what the Markdown leaves: wide tables scroll on their own, and code blocks get a language label. */
    function fixPage() {
        content.querySelectorAll("table").forEach(t => {
            if (t.parentElement && !t.parentElement.classList.contains("table-wrap")) {
                const wrap = document.createElement("div");
                wrap.className = "table-wrap";
                t.replaceWith(wrap);
                wrap.appendChild(t);
            }
        });
    }

    // ---- links ----

    document.addEventListener("click", event => {
        const a = /** @type {HTMLElement | null} */ (event.target instanceof Element ? event.target.closest("a") : null);
        if (!a)
            return;
        const external = a.getAttribute("data-external");
        const chapter = a.getAttribute("data-chapter");
        const file = a.getAttribute("data-file");
        const target = a.getAttribute("data-target");
        if (!external && !chapter && !file && !target && !a.getAttribute("href"))
            return;
        event.preventDefault();
        if (target)
            vscode.postMessage({ type: "open", target: JSON.parse(target) });
        else if (external)
            vscode.postMessage({ type: "external", href: external });
        else if (chapter)
            vscode.postMessage({ type: "navigate", book: a.getAttribute("data-book") || undefined, chapter, anchor: a.getAttribute("data-anchor") || undefined });
        else if (file)
            vscode.postMessage({ type: "file", path: file });
        else {
            const href = a.getAttribute("href") || "";
            if (href.startsWith("#") && current)
                vscode.postMessage({ type: "navigate", book: current.book.id, chapter: current.target.chapter, anchor: decodeURIComponent(href.substring(1)) });
            else if (/^(https?|mailto):/i.test(href))
                vscode.postMessage({ type: "external", href });
        }
    });

    // ---- toolbar ----

    back.addEventListener("click", () => vscode.postMessage({ type: "back" }));
    forward.addEventListener("click", () => vscode.postMessage({ type: "forward" }));
    $("home").addEventListener("click", () => vscode.postMessage({ type: "home" }));
    $("outlineToggle").addEventListener("click", () => {
        const hidden = document.body.classList.toggle("no-outline");
        saveState({ outline: !hidden });
    });
    chapters.addEventListener("change", () => {
        const [book, chapter] = chapters.value.split("\u0000");
        if (book && chapter)
            vscode.postMessage({ type: "navigate", book, chapter });
    });

    window.addEventListener("keydown", e => {
        if (e.altKey && e.key === "ArrowLeft") {
            vscode.postMessage({ type: "back" });
            e.preventDefault();
        } else if (e.altKey && e.key === "ArrowRight") {
            vscode.postMessage({ type: "forward" });
            e.preventDefault();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k" || e.key === "/" && document.activeElement !== search) {
            search.focus();
            search.select();
            e.preventDefault();
        }
    });
    window.addEventListener("mouseup", e => {
        if (e.button === 3) vscode.postMessage({ type: "back" });
        if (e.button === 4) vscode.postMessage({ type: "forward" });
    });

    function buildChapters(m) {
        chapters.innerHTML = "";
        const many = m.chapters.length > 1;
        for (const book of m.chapters) {
            const parent = many ? document.createElement("optgroup") : chapters;
            if (many) {
                /** @type {HTMLOptGroupElement} */ (parent).label = book.title;
                chapters.appendChild(parent);
            }
            for (const c of book.chapters) {
                const option = document.createElement("option");
                option.value = book.id + "\u0000" + c.id;
                option.textContent = c.title;
                if (book.id === m.book.id && c.id === m.target.chapter)
                    option.selected = true;
                parent.appendChild(option);
            }
        }
    }

    function buildFooter(m) {
        footer.innerHTML = "";
        const pager = document.createElement("div");
        pager.className = "pager";
        if (m.previous)
            pager.appendChild(chapterLink(m.book.id, m.previous, "← "));
        else
            pager.appendChild(document.createElement("span"));
        if (m.next)
            pager.appendChild(chapterLink(m.book.id, m.next, "", " →"));
        footer.appendChild(pager);

        if (m.book.source) {
            const source = document.createElement("p");
            source.className = "source";
            source.append("From ");
            if (m.book.sourceUrl) {
                const a = document.createElement("a");
                a.textContent = m.book.source;
                a.setAttribute("data-external", m.book.sourceUrl);
                a.href = m.book.sourceUrl;
                source.appendChild(a);
            } else
                source.append(m.book.source);
            if (m.book.id === "x16")
                source.append(", the Commander X16 Programmer's Reference Guide by the X16 community.");
            footer.appendChild(source);
        }
    }

    function chapterLink(bookId, c, before, after = "") {
        const a = document.createElement("a");
        a.textContent = before + c.title + after;
        a.href = "#";
        a.setAttribute("data-book", bookId);
        a.setAttribute("data-chapter", c.id);
        return a;
    }

    // ---- outline ----

    /** @type {{ anchor: string, link: HTMLElement }[]} */
    let outlineItems = [];

    function buildOutline(items) {
        outline.innerHTML = "";
        outlineItems = [];
        if (!items.length) {
            document.body.classList.add("outline-empty");
            return;
        }
        document.body.classList.remove("outline-empty");
        const title = document.createElement("div");
        title.className = "outline-title";
        title.textContent = "On this page";
        outline.appendChild(title);
        for (const item of items) {
            const a = document.createElement("a");
            a.textContent = item.text;
            a.href = "#" + item.anchor;
            a.className = "level" + item.level;
            a.title = item.text;
            outline.appendChild(a);
            outlineItems.push({ anchor: item.anchor, link: a });
        }
    }

    let scrollTimer = 0;
    scroller.addEventListener("scroll", () => {
        updateOutline();
        clearTimeout(scrollTimer);
        scrollTimer = setTimeout(() => {
            vscode.postMessage({ type: "scroll", top: scroller.scrollTop });
            saveState({ scroll: scroller.scrollTop });
        }, 150);
    });

    function updateOutline() {
        let active = undefined;
        const top = scroller.getBoundingClientRect().top + 80;
        for (const item of outlineItems) {
            const el = document.getElementById(item.anchor);
            if (el && el.getBoundingClientRect().top <= top)
                active = item;
            else if (el)
                break;
        }
        for (const item of outlineItems)
            item.link.classList.toggle("active", item === active);
        if (active) {
            const r = active.link.getBoundingClientRect(), o = outline.getBoundingClientRect();
            if (r.top < o.top || r.bottom > o.bottom)
                active.link.scrollIntoView({ block: "nearest" });
        }
    }

    // ---- search ----

    let searchTimer = 0;
    let selected = -1;
    /** @type {any[]} */
    let found = [];

    search.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            if (search.value.trim())
                vscode.postMessage({ type: "search", text: search.value });
            else
                hideResults();
        }, 120);
    });

    search.addEventListener("keydown", e => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (found.length) {
                selected = (selected + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length;
                highlight();
            }
            e.preventDefault();
        } else if (e.key === "Enter") {
            const r = found[selected >= 0 ? selected : 0];
            if (r)
                openResult(r);
            e.preventDefault();
        } else if (e.key === "Escape") {
            hideResults();
            search.blur();
        }
    });

    search.addEventListener("blur", () => setTimeout(hideResults, 150));
    search.addEventListener("focus", () => { if (found.length && search.value.trim()) results.hidden = false; });

    function showResults(list) {
        found = list;
        selected = list.length ? 0 : -1;
        results.innerHTML = "";
        if (!list.length) {
            const li = document.createElement("li");
            li.className = "empty";
            li.textContent = "Nothing found";
            results.appendChild(li);
        }
        list.forEach((r, i) => {
            const li = document.createElement("li");
            li.className = r.entry ? "entry" : "section";
            const title = document.createElement("div");
            title.className = "title";
            title.textContent = r.title;
            const detail = document.createElement("span");
            detail.className = "detail";
            detail.textContent = r.detail;
            title.appendChild(detail);
            li.appendChild(title);
            if (r.description) {
                const d = document.createElement("div");
                d.className = "description";
                d.textContent = r.description;
                li.appendChild(d);
            }
            li.addEventListener("mousedown", e => { e.preventDefault(); openResult(r); });
            li.addEventListener("mousemove", () => { if (selected !== i) { selected = i; highlight(); } });
            results.appendChild(li);
        });
        results.hidden = false;
        highlight();
    }

    function highlight() {
        [...results.children].forEach((li, i) => li.classList.toggle("selected", i === selected));
        const li = results.children[selected];
        li && li.scrollIntoView({ block: "nearest" });
    }

    function hideResults() {
        results.hidden = true;
    }

    function openResult(r) {
        hideResults();
        search.blur();
        vscode.postMessage({ type: "open", target: r.target });
    }

    function saveState(change) {
        state = { ...state, ...change };
        if (change.target)
            state.scroll = undefined;
        vscode.setState(state);
    }

    vscode.postMessage({ type: "ready" });
})();
