// Просмотр файла ТЭО прямо на странице — боковая панель (drawer),
// открывающаяся справа, по образцу панели просмотра файлов в Claude Code:
// тёмный хедер с именем файла и бейджем формата, спиннер загрузки, затем
// содержимое. .pdf показывается во встроенном iframe, .doc и .docx — там же:
// сервер делает из них PDF (?preview=1, utils/office_pdf.py), поэтому страницы
// выглядят как в Word. Если PDF сделать не вышло, .docx показываем упрощённо
// через mammoth.js, а для остального — сообщение и кнопка скачивания.
(function () {
    let requestToken = 0;

    function buildDrawer() {
        const drawer = document.createElement('div');
        drawer.id = 'teoViewerDrawer';
        drawer.className = 'teo-viewer-drawer';
        drawer.innerHTML = `
            <div class="teo-viewer-overlay" data-action="teo-close"></div>
            <div class="teo-viewer-panel">
                <div class="teo-viewer-header">
                    <div class="teo-viewer-title-group">
                        <span class="teo-viewer-title" id="teoViewerTitle"></span>
                        <span class="teo-viewer-badge" id="teoViewerBadge"></span>
                    </div>
                    <div class="teo-viewer-actions">
                        <a class="teo-viewer-action-btn" id="teoViewerDownload" title="Скачать">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" width="18" height="18">
                                <path d="M12 3V16M12 16L9 13M12 16L15 13"/>
                                <path d="M5 17V18C5 19.1046 5.89543 20 7 20H17C18.1046 20 19 19.1046 19 18V17"/>
                            </svg>
                        </a>
                        <button type="button" class="teo-viewer-action-btn" id="teoViewerExpand" title="На весь экран">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" width="18" height="18">
                                <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>
                            </svg>
                        </button>
                        <button type="button" class="teo-viewer-action-btn teo-viewer-close" data-action="teo-close" aria-label="Закрыть">&times;</button>
                    </div>
                </div>
                <div class="teo-viewer-body">
                    <div class="teo-viewer-loading" id="teoViewerLoading" role="status" aria-label="Загрузка документа">
                        <div class="doc-skeleton" aria-hidden="true">
                            <span class="sk sk-title"></span>
                            <span class="sk" style="width: 100%"></span>
                            <span class="sk" style="width: 94%"></span>
                            <span class="sk" style="width: 97%"></span>
                            <span class="sk" style="width: 62%"></span>
                            <span class="sk sk-gap" style="width: 100%"></span>
                            <span class="sk" style="width: 91%"></span>
                            <span class="sk" style="width: 96%"></span>
                            <span class="sk" style="width: 48%"></span>
                            <span class="sk sk-gap" style="width: 98%"></span>
                            <span class="sk" style="width: 88%"></span>
                            <span class="sk" style="width: 70%"></span>
                        </div>
                    </div>
                    <iframe id="teoViewerFrame" class="teo-viewer-frame" style="display:none;"></iframe>
                    <div class="teo-viewer-docx-page" id="teoViewerDocx" style="display:none;"></div>
                    <div class="teo-viewer-fallback" id="teoViewerFallback" style="display:none;">
                        <div class="teo-viewer-missing" id="teoViewerMissing" style="display:none;">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" width="44" height="44" aria-hidden="true">
                                <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z"/>
                                <path d="M14 3v5h5M10 12l4 4M14 12l-4 4"/>
                            </svg>
                            <h2>Файл не найден</h2>
                        </div>
                        <p id="teoViewerFallbackText">Предпросмотр для этого формата файла недоступен в браузере.</p>
                        <a class="main-btn main-btn-primary apple-button" id="teoViewerFallbackDownload">Скачать файл</a>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(drawer);

        drawer.querySelectorAll('[data-action="teo-close"]').forEach((el) => {
            el.addEventListener('click', close);
        });

        document.getElementById('teoViewerExpand').addEventListener('click', () => {
            drawer.classList.toggle('teo-viewer-fullscreen');
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && drawer.classList.contains('active')) close();
        });

        return drawer;
    }

    function close() {
        const drawer = document.getElementById('teoViewerDrawer');
        if (!drawer) return;
        drawer.classList.remove('active');
        drawer.classList.remove('teo-viewer-fullscreen');
        const frame = document.getElementById('teoViewerFrame');
        if (frame) frame.src = 'about:blank';
        requestToken += 1;
    }

    function showLoading() {
        document.getElementById('teoViewerLoading').style.display = 'flex';
        document.getElementById('teoViewerFrame').style.display = 'none';
        document.getElementById('teoViewerDocx').style.display = 'none';
        document.getElementById('teoViewerFallback').style.display = 'none';
    }

    // Файла на сервере нет: скачивать нечего, поэтому кнопки скачивания прячем.
    function setMissing(missing) {
        document.getElementById('teoViewerMissing').style.display = missing ? '' : 'none';
        document.getElementById('teoViewerFallbackDownload').style.display = missing ? 'none' : '';
        document.getElementById('teoViewerDownload').style.display = missing ? 'none' : '';
    }

    function showMissing(downloadUrl) {
        showFallback('Возможно, его удалили или переместили. Попросите автора прикрепить файл ещё раз.', downloadUrl);
        setMissing(true);
    }

    // Без проверки iframe показал бы внутри панели страницу 404 всего сайта.
    // Для Word на этом же запросе сервер готовит PDF. 0 — нет связи.
    async function checkStatus(url) {
        try {
            return (await fetch(url, { method: 'HEAD' })).status;
        } catch (e) {
            return 0;
        }
    }

    function showFallback(message, downloadUrl) {
        document.getElementById('teoViewerLoading').style.display = 'none';
        document.getElementById('teoViewerFrame').style.display = 'none';
        document.getElementById('teoViewerDocx').style.display = 'none';
        const fallback = document.getElementById('teoViewerFallback');
        fallback.style.display = 'flex';
        document.getElementById('teoViewerFallbackText').textContent = message;
        document.getElementById('teoViewerFallbackDownload').href = downloadUrl;
    }

    async function renderDocx(viewUrl, downloadUrl, token) {
        if (typeof mammoth === 'undefined') {
            showFallback('Не удалось загрузить модуль просмотра документов.', downloadUrl);
            return;
        }
        try {
            const response = await fetch(viewUrl);
            if (!response.ok) throw new Error('fetch failed');
            const arrayBuffer = await response.arrayBuffer();
            if (token !== requestToken) return;

            const result = await mammoth.convertToHtml({ arrayBuffer });
            if (token !== requestToken) return;

            const docxContainer = document.getElementById('teoViewerDocx');
            docxContainer.innerHTML = result.value || '<p><em>Документ пуст</em></p>';

            document.getElementById('teoViewerLoading').style.display = 'none';
            document.getElementById('teoViewerFallback').style.display = 'none';
            docxContainer.style.display = 'block';
        } catch (e) {
            console.error('[TeoViewer] docx render error', e);
            if (token !== requestToken) return;
            showFallback('Не удалось отобразить предпросмотр документа. Попробуйте скачать файл.', downloadUrl);
        }
    }

    function renderPdf(viewUrl, downloadUrl, token) {
        const frame = document.getElementById('teoViewerFrame');

        frame.onload = () => {
            if (token !== requestToken) return;
            document.getElementById('teoViewerLoading').style.display = 'none';
        };
        frame.onerror = () => {
            if (token !== requestToken) return;
            showFallback('Не удалось отобразить PDF. Попробуйте скачать файл.', downloadUrl);
        };

        frame.src = viewUrl;
        frame.style.display = 'block';
    }

    async function open(viewUrl, originalName) {
        if (!viewUrl) return;
        const drawer = document.getElementById('teoViewerDrawer') || buildDrawer();
        const token = ++requestToken;

        const withParam = (param) => `${viewUrl}${viewUrl.includes('?') ? '&' : '?'}${param}`;
        const downloadUrl = withParam('download=1');
        const ext = (originalName || '').split('.').pop().toLowerCase();

        document.getElementById('teoViewerTitle').textContent = originalName || 'ТЭО';
        document.getElementById('teoViewerBadge').textContent = ext.toUpperCase();
        document.getElementById('teoViewerDownload').href = downloadUrl;

        drawer.classList.add('active');
        setMissing(false);
        showLoading();

        const isWord = ext === 'doc' || ext === 'docx';
        const previewUrl = isWord ? withParam('preview=1') : viewUrl;
        const status = await checkStatus(previewUrl);
        if (token !== requestToken) return;
        if (status === 404) {
            showMissing(downloadUrl);
            return;
        }

        if (ext === 'pdf') {
            renderPdf(viewUrl, downloadUrl, token);
        } else if (isWord && status === 200) {
            renderPdf(`${previewUrl}#navpanes=0&view=FitH`, downloadUrl, token);
        } else if (ext === 'docx') {
            renderDocx(viewUrl, downloadUrl, token);
        } else {
            showFallback('Предпросмотр этого файла недоступен в браузере — откройте его после скачивания.', downloadUrl);
        }
    }

    window.TeoViewer = { open, close };
})();
