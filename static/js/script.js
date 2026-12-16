document.addEventListener('DOMContentLoaded', () => {
    const chatForm = document.getElementById('chatForm');
    const userInput = document.getElementById('userInput');
    const sendBtn = document.getElementById('sendBtn');
    const messagesContainer = document.getElementById('messagesContainer');
    const typingIndicator = document.getElementById('typingIndicator');
    const clearChatBtn = document.getElementById('clearChatBtn');
    const mobileToggleBtn = document.getElementById('mobileToggleBtn');
    const sidebar = document.getElementById('sidebar');
    const promptChips = document.querySelectorAll('.prompt-chip');

    // Auto-resize textarea
    userInput.addEventListener('input', () => {
        userInput.style.height = 'auto';
        userInput.style.height = Math.min(userInput.scrollHeight, 120) + 'px';
    });

    // Enter key submits form (Shift+Enter for newline)
    userInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            chatForm.dispatchEvent(new Event('submit'));
        }
    });

    // Mobile sidebar toggle
    if (mobileToggleBtn) {
        mobileToggleBtn.addEventListener('click', () => {
            sidebar.classList.toggle('open');
        });
    }

    // Quick prompt chips
    promptChips.forEach(chip => {
        chip.addEventListener('click', () => {
            const query = chip.getAttribute('data-query');
            if (query) {
                userInput.value = query;
                if (window.innerWidth <= 900) {
                    sidebar.classList.remove('open');
                }
                chatForm.dispatchEvent(new Event('submit'));
            }
        });
    });

    // Clear chat
    clearChatBtn.addEventListener('click', () => {
        const introMessage = messagesContainer.querySelector('.intro-message');
        messagesContainer.innerHTML = '';
        if (introMessage) {
            messagesContainer.appendChild(introMessage);
        }
    });

    // Handle form submit
    chatForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const message = userInput.value.trim();
        if (!message) return;

        // Append user message
        appendMessage('user', message);
        userInput.value = '';
        userInput.style.height = 'auto';
        sendBtn.disabled = true;

        // Show typing indicator & scroll
        typingIndicator.classList.add('active');
        scrollToBottom();

        let botMsg = null;
        try {
            const response = await fetch('/stream', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ msg: message })
            });

            if (!response.ok || !response.body) {
                let errorText = 'Failed to receive answer from medical assistant.';
                try { errorText = (await response.json()).error || errorText; } catch (_) {}
                appendMessage('bot', `⚠️ Error: ${errorText}`);
                return;
            }

            let answerText = '';
            let gotError = false;
            let renderQueued = false;

            const render = () => {
                renderQueued = false;
                botMsg.text.innerHTML = formatMarkdown(answerText, true);
                scrollToBottom();
            };

            await readSSE(response.body, (event, data) => {
                if (event === 'token') {
                    if (!botMsg) {
                        typingIndicator.classList.remove('active');
                        botMsg = appendMessage('bot', '');
                        botMsg.text.classList.add('streaming');
                    }
                    answerText += data.text || '';
                    if (!renderQueued) {
                        renderQueued = true;
                        requestAnimationFrame(render);
                    }
                } else if (event === 'sources') {
                    if (botMsg) botMsg.setSources(data.sources || []);
                } else if (event === 'done') {
                    if (!botMsg) botMsg = appendMessage('bot', '');
                    answerText = data.answer || answerText;
                    botMsg.text.innerHTML = formatMarkdown(answerText);
                } else if (event === 'error') {
                    gotError = true;
                    typingIndicator.classList.remove('active');
                    if (botMsg && answerText) {
                        botMsg.text.innerHTML = formatMarkdown(answerText) + `\n\n⚠️ ${escapeHtml(data.error || 'Error')}`;
                    } else {
                        if (botMsg) botMsg.el.remove();
                        botMsg = appendMessage('bot', `⚠️ Error: ${data.error || 'Failed to receive answer from medical assistant.'}`);
                    }
                }
            });

            if (!botMsg && !gotError) {
                appendMessage('bot', '⚠️ Error: The answer stream ended unexpectedly. Please try again.');
            }
        } catch (err) {
            appendMessage('bot', '⚠️ Connection error. Please verify the server is running.');
            console.error(err);
        } finally {
            if (botMsg) botMsg.text.classList.remove('streaming');
            typingIndicator.classList.remove('active');
            sendBtn.disabled = false;
            scrollToBottom();
            userInput.focus();
        }
    });

    // Reads a Server-Sent Events stream from a fetch() body and calls onEvent(event, data) per message.
    async function readSSE(body, onEvent) {
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        const dispatch = (block) => {
            let event = 'message';
            const dataLines = [];
            for (const line of block.split('\n')) {
                if (line.startsWith('event:')) event = line.slice(6).trim();
                else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
            }
            if (!dataLines.length) return;
            let data;
            try { data = JSON.parse(dataLines.join('\n')); } catch (_) { return; }
            onEvent(event, data);
        };
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
            let idx;
            while ((idx = buffer.indexOf('\n\n')) !== -1) {
                dispatch(buffer.slice(0, idx));
                buffer = buffer.slice(idx + 2);
            }
        }
        if (buffer.trim()) dispatch(buffer);
    }

    function appendMessage(sender, text, sources = []) {
        const msgDiv = document.createElement('div');
        msgDiv.className = `message ${sender}-message`;

        const timeString = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        let avatarHtml = '';
        let headerHtml = '';

        if (sender === 'user') {
            avatarHtml = `<div class="msg-avatar"><i class="fa-solid fa-user"></i></div>`;
            headerHtml = `
                <div class="msg-header">
                    <span class="user-name">You</span>
                    <span class="msg-time">${timeString}</span>
                </div>
            `;
        } else {
            avatarHtml = `<div class="msg-avatar"><i class="fa-solid fa-user-doctor"></i></div>`;
            headerHtml = `
                <div class="msg-header">
                    <span class="bot-name">MediBot</span>
                    <span class="msg-time">${timeString}</span>
                </div>
            `;
        }

        // Format basic markdown (bold, lists, paragraphs)
        const formattedContent = formatMarkdown(text);

        msgDiv.innerHTML = `
            ${avatarHtml}
            <div class="msg-content">
                ${headerHtml}
                <div class="msg-text">${formattedContent}</div>
                ${renderSources(sources)}
            </div>
        `;

        messagesContainer.appendChild(msgDiv);
        scrollToBottom();

        const contentDiv = msgDiv.querySelector('.msg-content');
        return {
            el: msgDiv,
            text: msgDiv.querySelector('.msg-text'),
            setSources(list) {
                const old = contentDiv.querySelector('.sources-box');
                if (old) old.remove();
                contentDiv.insertAdjacentHTML('beforeend', renderSources(list));
            }
        };
    }

    function renderSources(sources) {
        if (!Array.isArray(sources) || sources.length === 0) return '';
        const pages = sources.map(s => escapeHtml(String(s.page))).join(', ');
        const items = sources.map(s => `
                <div class="source-item">
                    <div class="source-page"><i class="fa-solid fa-book-medical"></i> Page ${escapeHtml(String(s.page))}${s.source ? ` · ${escapeHtml(String(s.source))}` : ''}</div>
                    <div class="source-excerpt">${escapeHtml(String(s.excerpt || ''))}</div>
                </div>`).join('');
        return `
            <details class="sources-box">
                <summary>Sources: Page ${pages}</summary>
                ${items}
            </details>`;
    }

    function formatMarkdown(text, streaming = false) {
        let src = text;
        // While streaming, close an unfinished **bold** so it renders instead of showing raw asterisks
        if (streaming && (src.match(/\*\*/g) || []).length % 2 === 1) src += '**';
        let clean = escapeHtml(src);
        // Headings (#, ##, ###) -> bold line
        clean = clean.replace(/^#{1,6}\s+(.*)$/gm, '<strong>$1</strong>');
        // Bold **text**
        clean = clean.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
        // Bullet points (also indented ones): "* item" / "- item"
        clean = clean.replace(/^(\s*)[\*\-]\s+/gm, '$1• ');
        // Italic *text* (not touching bullets or bold)
        clean = clean.replace(/(^|[^*\w])\*([^\s*][^*\n]*?)\*(?![*\w])/g, '$1<em>$2</em>');
        return clean;
    }

    function escapeHtml(str) {
        return str
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    function scrollToBottom() {
        messagesContainer.scrollTop = messagesContainer.scrollHeight;
    }
});
