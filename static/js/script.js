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
    const newChatBtn = document.getElementById('newChatBtn');
    const recentChatsEl = document.getElementById('recentChats');
    const introMessage = messagesContainer.querySelector('.intro-message');

    // ---------- Chat history (saved in localStorage) ----------
    const STORE_KEY = 'medibot.chats.v1';
    const CURRENT_KEY = 'medibot.currentChatId';
    const MAX_CHATS = 30;
    const HISTORY_FOR_FOLLOWUPS = 4; // last 2 question/answer pairs

    function newId() {
        return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    }

    function newChat() {
        return { id: newId(), title: '', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
    }

    function loadChats() {
        try {
            const data = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
            return Array.isArray(data) ? data.filter(c => c && c.id && Array.isArray(c.messages) && c.messages.length) : [];
        } catch (_) {
            return [];
        }
    }

    function saveChats() {
        chats.sort((a, b) => b.updatedAt - a.updatedAt);
        chats = chats.slice(0, MAX_CHATS);
        while (true) {
            try {
                localStorage.setItem(STORE_KEY, JSON.stringify(chats));
                localStorage.setItem(CURRENT_KEY, currentChat.id);
                return;
            } catch (_) {
                // Storage full: drop the oldest chat (never the current one) and retry
                const oldest = [...chats].reverse().find(c => c.id !== currentChat.id);
                if (!oldest) return;
                chats = chats.filter(c => c !== oldest);
            }
        }
    }

    let chats = loadChats();
    let currentChat = chats.find(c => c.id === localStorage.getItem(CURRENT_KEY)) || newChat();

    function recordMessage(chat, role, content, sources = []) {
        const now = Date.now();
        chat.messages.push({ role, content, sources, time: now });
        if (!chat.title && role === 'user') chat.title = content.length > 48 ? content.slice(0, 48).trim() + '…' : content;
        chat.updatedAt = now;
        if (!chats.includes(chat)) chats.unshift(chat);
        saveChats();
        renderRecentChats();
    }

    function historyForRequest(chat) {
        return chat.messages.slice(-HISTORY_FOR_FOLLOWUPS).map(m => ({ role: m.role, content: m.content }));
    }

    function formatWhen(ts) {
        const d = new Date(ts);
        const today = new Date();
        if (d.toDateString() === today.toDateString()) {
            return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        }
        return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
    }

    function renderRecentChats() {
        if (!chats.length) {
            recentChatsEl.innerHTML = '<div class="recent-empty">No saved chats yet</div>';
            return;
        }
        recentChatsEl.innerHTML = chats.map(c => `
            <button type="button" class="recent-chat${c.id === currentChat.id ? ' active' : ''}" data-id="${escapeHtml(c.id)}" title="${escapeHtml(c.title || 'Untitled chat')}">
                <span class="recent-chat-title">${escapeHtml(c.title || 'Untitled chat')}</span>
                <span class="recent-chat-meta">${formatWhen(c.updatedAt)} · ${Math.ceil(c.messages.length / 2)} question${c.messages.length > 2 ? 's' : ''}</span>
            </button>`).join('');
    }

    function clearMessagesUI() {
        messagesContainer.innerHTML = '';
        if (introMessage) messagesContainer.appendChild(introMessage);
    }

    function showChat(chat) {
        currentChat = chat;
        clearMessagesUI();
        for (const m of chat.messages) {
            appendMessage(m.role === 'user' ? 'user' : 'bot', m.content, m.sources || [], m.time);
        }
        localStorage.setItem(CURRENT_KEY, chat.id);
        renderRecentChats();
        setSidebarOpen(false);
        scrollToBottom();
    }

    recentChatsEl.addEventListener('click', (e) => {
        const item = e.target.closest('.recent-chat');
        if (!item) return;
        const chat = chats.find(c => c.id === item.dataset.id);
        if (chat && chat !== currentChat) showChat(chat);
    });

    newChatBtn.addEventListener('click', () => {
        showChat(newChat());
        userInput.focus();
    });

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

    // Mobile sidebar: slide-in drawer that closes on backdrop tap or Escape
    const sidebarBackdrop = document.getElementById('sidebarBackdrop');

    function setSidebarOpen(open) {
        sidebar.classList.toggle('open', open);
        if (sidebarBackdrop) {
            sidebarBackdrop.hidden = false;
            sidebarBackdrop.classList.toggle('visible', open);
        }
        if (mobileToggleBtn) {
            mobileToggleBtn.setAttribute('aria-expanded', String(open));
            mobileToggleBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
        }
    }

    if (mobileToggleBtn) {
        mobileToggleBtn.addEventListener('click', () => {
            setSidebarOpen(!sidebar.classList.contains('open'));
        });
    }
    if (sidebarBackdrop) {
        sidebarBackdrop.addEventListener('click', () => setSidebarOpen(false));
    }
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && sidebar.classList.contains('open')) setSidebarOpen(false);
    });
    window.matchMedia('(min-width: 901px)').addEventListener('change', (e) => {
        if (e.matches) setSidebarOpen(false);
    });

    // Keep the input visible above the on-screen keyboard (iOS doesn't resize the layout viewport)
    if (window.visualViewport) {
        const syncAppHeight = () => {
            document.documentElement.style.setProperty('--app-height', `${window.visualViewport.height}px`);
            window.scrollTo(0, 0);
        };
        window.visualViewport.addEventListener('resize', syncAppHeight);
        syncAppHeight();
    }
    userInput.addEventListener('focus', () => setTimeout(scrollToBottom, 300));

    // Quick prompt chips
    promptChips.forEach(chip => {
        chip.addEventListener('click', () => {
            const query = chip.getAttribute('data-query');
            if (query) {
                userInput.value = query;
                setSidebarOpen(false);
                chatForm.dispatchEvent(new Event('submit'));
            }
        });
    });

    // Clear only the current chat; other saved chats stay
    clearChatBtn.addEventListener('click', () => {
        chats = chats.filter(c => c !== currentChat);
        currentChat = newChat();
        saveChats();
        showChat(currentChat);
    });

    // Handle form submit
    chatForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const message = userInput.value.trim();
        if (!message) return;

        // History is taken before adding the new question; answers go to the chat the question was asked in
        const chat = currentChat;
        const history = historyForRequest(chat);
        appendMessage('user', message);
        recordMessage(chat, 'user', message);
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
                body: JSON.stringify({ msg: message, history })
            });

            if (!response.ok || !response.body) {
                let errorText = 'Failed to receive answer from medical assistant.';
                try { errorText = (await response.json()).error || errorText; } catch (_) {}
                appendMessage('bot', `⚠️ Error: ${errorText}`);
                return;
            }

            let answerText = '';
            let answerSources = [];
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
                    answerSources = data.sources || [];
                    if (botMsg) botMsg.setSources(answerSources);
                } else if (event === 'done') {
                    if (!botMsg) botMsg = appendMessage('bot', '');
                    answerText = data.answer || answerText;
                    botMsg.text.innerHTML = formatMarkdown(answerText);
                    recordMessage(chat, 'assistant', answerText, answerSources);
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

    function appendMessage(sender, text, sources = [], time = null) {
        const msgDiv = document.createElement('div');
        msgDiv.className = `message ${sender}-message`;

        const timeString = time ? formatWhen(time) : new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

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

    // Restore the last open chat (or start a fresh one)
    showChat(currentChat);
});
