import { normalizeText, normalizeName, capitalizeWords } from './src/normalize.js';
import { buildMenuCacheFromPrompt, getMenuCache } from './src/menu-cache.js';
import { extractQuantity, extractModifiers } from './src/qty-mods.js';
import { decideCommit, resetDecider } from './src/decider.js';
import { PosQueue } from './src/pos-queue.js';
import { recordEvent, metrics, addLatencySample, logMetricsThrottled } from './src/telemetry.js';
import { loadConfigFromEnv } from './src/config.js';
class SimpleVoiceToText {
    constructor() {
        this.ws = null;
        this.audioStream = null;
        this.isConnected = false;
        this.isRecording = false;
        this.apiKey = null;
        this.model = 'models/gemini-2.0-flash-live-001';
        this.endpoint = null;
        this.sampleRate = 16000;
        
        // WebSocket for POS communication
        this.posWebSocket = null;

        // Debouncing for order processing
        this.orderProcessingTimeout = null;
        this.fullTranscription = '';
        this.orderProcessed = false;
        this.menuCache = {
            promptText: '',
            items: {},
            lastBuilt: 0
        };
        this.partialOrderState = new Map();
        this.userTranscription = '';
        this.logTimers = {};
        this.metrics = metrics;
        this.metrics.cacheHits = 0;
        this.metrics.cacheMisses = 0;
        this.metrics.dispatchLatencyMs.length = 0;
        this.metrics.wsReconnects = 0;
        this.metrics.lastMetricsLog = 0;
        this.lastInputTimestamp = 0;
        this.debugLog = [];
        window.voiceAppDebugLog = this.debugLog;
        this.lastProcessedSignature = null;

        this.config = loadConfigFromEnv();
        recordEvent('config_loaded', { mode: this.config.VOICE_ASR_MODE, commit: this.config.ASR_COMMIT });
        this.posQueue = new PosQueue({ maxSize: Number(this.config.POS_QUEUE_MAX) || 200 });
        this.matcherRequestId = 0;
        try {
            this.matcherWorker = new Worker(new URL('./src/matcher.worker.js', import.meta.url), { type: 'module' });
            this.pendingMatcherRequests = new Map();
            this.matcherWorker.onmessage = (event) => this.handleMatcherMessage(event);
        } catch (error) {
            console.error('Failed to initialize matcher worker:', error);
            this.matcherWorker = null;
            this.pendingMatcherRequests = new Map();
        }

        this.initializeElements();
        this.connectToPOS();
        this.loadConfig();
    }

    getTimestamp() {
        if (typeof performance !== 'undefined' && performance.now) {
            return performance.now();
        }
        return Date.now();
    }

    logThrottled(key, message, interval = 2000) {
        const now = this.getTimestamp();
        if (!this.logTimers[key] || (now - this.logTimers[key]) >= interval) {
            this.logTimers[key] = now;
            console.log(message);
        }
    }

    recordDebug(event, payload = {}) {
        const entry = {
            ts: this.getTimestamp(),
            event,
            payload
        };
        this.debugLog.push(entry);
        if (this.debugLog.length > 200) {
            this.debugLog.shift();
        }
        window.voiceAppDebugLog = this.debugLog;
        if (window.VOICE_LOG_LEVEL === 'debug') {
            console.debug('[voice-debug]', event, payload);
        }
    }

    invalidateMenuCache() {
        this.menuCache = {
            promptText: '',
            items: {},
            lastBuilt: 0
        };
    }

    handleMatcherMessage(event) {
        const data = event.data || {};
        if (data.type === 'INDEXED') {
            recordEvent('matcher_indexed', { count: data.count || 0 });
            return;
        }

        if (data.type === 'MATCH_RESULT') {
            const { requestId, results = [] } = data;
            this.recordDebug('matcher_result', { count: Array.isArray(results) ? results.length : 0 });
            if (requestId != null && this.pendingMatcherRequests?.has(requestId)) {
                const pending = this.pendingMatcherRequests.get(requestId);
                this.pendingMatcherRequests.delete(requestId);
                pending.resolve(results);
            } else if (requestId != null) {
                recordEvent('matcher_result_unclaimed', { requestId });
            }
        }
    }

    requestMatcher(text, { topK = 5 } = {}) {
        if (!this.matcherWorker) {
            return Promise.resolve([]);
        }

        const requestId = ++this.matcherRequestId;

        return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
                if (this.pendingMatcherRequests.has(requestId)) {
                    this.pendingMatcherRequests.delete(requestId);
                    recordEvent('matcher_timeout', { requestId });
                    reject(new Error('Matcher worker timed out'));
                }
            }, 1500);

            this.pendingMatcherRequests.set(requestId, {
                resolve: (results) => {
                    clearTimeout(timeout);
                    resolve(results);
                },
                reject: (error) => {
                    clearTimeout(timeout);
                    reject(error);
                }
            });

            try {
                this.matcherWorker.postMessage({ type: 'MATCH', text, topK, requestId });
            } catch (error) {
                clearTimeout(timeout);
                this.pendingMatcherRequests.delete(requestId);
                reject(error);
            }
        });
    }

    buildMenuCache(force = false) {
        const promptText = this.promptInput ? (this.promptInput.value || '').trim() : '';
        if (!force && this.menuCache.promptText === promptText && Object.keys(this.menuCache.items).length) {
            this.metrics.cacheHits++;
            return this.menuCache.items;
        }

        const cache = buildMenuCacheFromPrompt(promptText);
        const items = {};
        cache.byKey.forEach((item, key) => {
            items[key] = { name: item.name, price: item.price, keywords: item.tokens || [] };
        });
        this.menuCache = {
            promptText,
            items,
            lastBuilt: this.getTimestamp()
        };
        this.metrics.cacheMisses++;
        if (this.matcherWorker) {
            this.matcherWorker.postMessage({ type: 'INDEX', menu: cache.items });
        }
        this.logThrottled('menuCache', `Menu cache rebuilt with ${cache.items.length} item(s).`);
        return items;
    }

    logMetrics() {
        logMetricsThrottled();
    }

    
    connectToPOS() {
        try {
            const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            this.posWebSocket = new WebSocket(`${protocol}//${window.location.host}`);
            this.posQueue.attach(this.posWebSocket);
            
            this.posWebSocket.onopen = () => {
                console.log('Connected to POS WebSocket');
                recordEvent('ws_open_pos');
            };
            
            this.posWebSocket.onclose = () => {
                console.log('POS WebSocket disconnected, attempting to reconnect...');
                this.metrics.wsReconnects += 1;
                recordEvent('ws_close_pos');
                setTimeout(() => this.connectToPOS(), 3000);
            };
            
            this.posWebSocket.onerror = (error) => {
                console.error('POS WebSocket error:', error);
                recordEvent('ws_error_pos', { message: String(error) });
            };
        } catch (error) {
            console.error('Failed to connect to POS WebSocket:', error);
            recordEvent('ws_init_fail', { message: String(error) });
        }
    }
    
    async processCompleteOrder(transcription) {
        if (this.orderProcessed) {
            console.log('⏳ Order processing already in progress, skipping duplicate trigger.');
            return;
        }

        this.orderProcessed = true;
        let processedSuccessfully = false;
        this.recordDebug('process_complete_order', { length: transcription.length });
        this.lastInputTimestamp = this.getTimestamp();

        // Process individual items as they appear
        console.log('🔍 Checking for new items to process...');

        console.log('🚀 Processing complete order:', transcription);
        console.log('📤 Preparing order dispatch via POS queue...');

        try {
            // Extract JSON from markdown code block - get the LAST complete JSON block
            let jsonString = transcription;
            if (transcription.includes('```json')) {
                // Find all complete JSON blocks
                const jsonMatches = [...transcription.matchAll(/```json\s*([\s\S]*?)\s*```/g)];
                if (jsonMatches.length > 0) {
                    // Use the last (most recent) complete JSON block
                    jsonString = jsonMatches[jsonMatches.length - 1][1];
                    console.log(`📋 Extracted JSON block ${jsonMatches.length} of ${jsonMatches.length}:`, jsonString);
                }
            }

            // Clean up the JSON string (fix common formatting issues)
            jsonString = jsonString
                .replace(/(\d)\s*\.\s*(\d+)/g, '$1.$2')  // Fix "2 . 50" or "2. 50" -> "2.50"
                .replace(/-\s+(\d)/g, '-$1')            // Fix "- 0.20" -> "-0.20"
                .replace(/(\d)\s+(\d)/g, '$1$2')            // Fix "8.0 0" -> "8.00"
                .replace(/}\s*,\s*]/g, '}]')            // Fix "}, ]" -> "}]"
                .replace(/,\s*}/g, '}');                // Fix ", }" -> "}"

            jsonString = jsonString.replace(/(:\s*-?\d[\d\s\.]*)/g, segment => segment.replace(/\s+/g, ''));

            console.log('🧹 Cleaned JSON:', jsonString);

            // Parse the JSON response from transcription
            let jsonOrder;
            try {
                jsonOrder = JSON.parse(jsonString);
                jsonOrder = this.normalizeKeys(jsonOrder);
                console.log('✅ Parsed JSON from transcription:', jsonOrder);
                this.recordDebug('process_json_parsed', { items: Array.isArray(jsonOrder.items) ? jsonOrder.items.length : 0 });

                if (jsonOrder.items) {
                    this.buildMenuCache();
                    jsonOrder.items = jsonOrder.items.map(item => {
                        const rawName = item.name ?? item.item ?? item.title ?? '';
                        const sanitizedName = this.normalizeItemName(rawName);
                        const canon = this.getCanonicalMenuName(sanitizedName);
                        const finalName = this.normalizeItemName(canon?.name || sanitizedName || 'Unknown item');
                        const parsedQuantity = Number(item.quantity);
                        const quantity = Number.isFinite(parsedQuantity) && parsedQuantity > 0 ? parsedQuantity : 1;
                        const parsedPrice = Number(item.base_price ?? item.price ?? item.unit_price);
                        const finalPrice = canon?.price != null ? canon.price : (Number.isFinite(parsedPrice) ? parsedPrice : 0);
                        return {
                            name: finalName,
                            quantity,
                            price: finalPrice
                        };
                    });
                    console.log('🔄 Converted to standard format with canonical names:', jsonOrder);
                }

                const signature = JSON.stringify(jsonOrder.items || []);
                if (this.lastProcessedSignature === signature) {
                    this.recordDebug('duplicate_json', { items: jsonOrder.items ? jsonOrder.items.length : 0 });
                    processedSuccessfully = true;
                    this.orderProcessed = false;
                    return;
                }
                this.lastProcessedSignature = signature;
            } catch (error) {
                console.error('❌ Failed to parse JSON from transcription:', error);
                this.recordDebug('process_json_error', { error: String(error).slice(0, 200) });
                console.log('📝 Raw transcription:', transcription);
                return;
            }

            if (!jsonOrder?.items || jsonOrder.items.length === 0) {
                console.warn('⚠️ Parsed JSON did not contain any items.');
                return;
            }

            const dispatchedTotal = this.dispatchItemsToPOS(jsonOrder.items);
            if (dispatchedTotal > 0) {
                console.log(`✅ Successfully sent ${dispatchedTotal} item(s) to POS`);
            } else {
                console.log('ℹ️ Structured order already reflected in POS state.');
            }
            // Clear transcription to prevent reprocessing
            this.clearTranscription();
            this.fullTranscription = '';
            processedSuccessfully = true;
        } catch (error) {
            console.error('❌ Error processing order:', error);
        } finally {
            if (!processedSuccessfully) {
                console.log('🔁 Order processing incomplete, allowing retry when new data arrives.');
            }
            this.orderProcessed = false;
        }
    }

    normalizeKeys(data) {
        if (Array.isArray(data)) {
            return data.map(item => this.normalizeKeys(item));
        }
        if (data && typeof data === 'object') {
            const normalized = {};
            Object.keys(data).forEach(key => {
                const safeKey = key.replace(/\s+/g, '');
                normalized[safeKey] = this.normalizeKeys(data[key]);
            });
            return normalized;
        }
        return data;
    }

    normalizeItemName(name) {
        const normalized = normalizeName(name);
        return capitalizeWords(normalized);
    }

    // Map a possibly spaced-out name (e.g., "T eh tarik") to a menu item
    getCanonicalMenuName(rawName) {
        if (!rawName) return null;
        const normalized = normalizeName(String(rawName));
        let cache;
        try {
            cache = getMenuCache();
        } catch (error) {
            return null;
        }

        const primary = cache.byKey.get(normalized);
        if (primary) {
            return { name: primary.name, price: primary.price };
        }

        const compact = normalized.replace(/\s+/g, '');
        for (const [key, item] of cache.byKey.entries()) {
            if (key.replace(/\s+/g, '') === compact) {
                return { name: item.name, price: item.price };
            }
        }

        return null;
    }

    fallbackMatcherResults(text) {
        let cache;
        try {
            cache = getMenuCache();
        } catch (error) {
            return [];
        }

        const orders = this.parseOrderFromText(text, { chunk: true }) || [];
        const seen = new Set();
        return orders
            .map(order => {
                const key = normalizeName(order.item || order.name || '');
                if (!key || seen.has(key)) {
                    return null;
                }
                const item = cache.byKey.get(key);
                if (!item) {
                    return null;
                }
                seen.add(key);
                return {
                    itemId: item.id,
                    name: item.name,
                    score: 0.85,
                    span: [0, text.length],
                    text
                };
            })
            .filter(Boolean);
    }

    async processTranscriptChunk(text, { isFinal = false, source = 'input' } = {}) {
        if (!text || this.config.VOICE_ASR_MODE === 'llm_json') {
            return;
        }

        const normalized = normalizeText(text);
        if (!normalized) {
            return;
        }

        recordEvent(isFinal ? 'asr_final' : 'asr_partial', { length: normalized.length, source });

        this.buildMenuCache();

        let matches = [];
        if (this.matcherWorker) {
            try {
                matches = await this.requestMatcher(normalized, { topK: 5 });
            } catch (error) {
                recordEvent('matcher_error', { message: String(error).slice(0, 200) });
            }
        }

        if (!matches.length) {
            matches = this.fallbackMatcherResults(normalized);
        }

        if (!matches.length) {
            return;
        }

        let cache;
        try {
            cache = getMenuCache();
        } catch (error) {
            recordEvent('cache_missing');
            return;
        }

        const parsed = matches
            .map(match => {
                const item = cache.byId.get(match.itemId);
                if (!item) {
                    return null;
                }
                const quantity = extractQuantity(normalized, match.span);
                const mods = extractModifiers(normalized, match.span, item);
                return {
                    itemId: item.id,
                    name: item.name,
                    quantity,
                    mods,
                    score: match.score ?? 1
                };
            })
            .filter(Boolean);

        if (!parsed.length) {
            return;
        }

        const committed = decideCommit({ isFinal, parsed, config: this.config });
        if (!committed.length) {
            return;
        }

        const dispatchItems = committed
            .map(entry => {
                const item = cache.byId.get(entry.itemId);
                if (!item) {
                    return null;
                }
                const quantity = Math.max(1, entry.quantity || 1);
                return {
                    name: item.name,
                    price: item.price,
                    quantity
                };
            })
            .filter(Boolean);

        if (!dispatchItems.length) {
            return;
        }

        recordEvent(isFinal ? 'commit_final' : 'commit_partial', { items: dispatchItems.length });

        try {
            const dispatched = this.dispatchItemsToPOS(dispatchItems);
            if (dispatched > 0) {
                logMetricsThrottled();
            }
        } catch (error) {
            console.error('Failed to dispatch items from transcript chunk:', error);
            recordEvent('dispatch_error', { message: String(error).slice(0, 200) });
        }
    }
    
    extractMenuFromPrompt() {
        return this.buildMenuCache();
    }

    parseOrderFromText(text, options = {}) {
        const orders = [];
        const { chunk = false } = options;
        if (!chunk) {
            this.logThrottled('parseOrder', `Parsing order text (${text.length} chars)`, 2000);
        }
        
        // Check if this is a structured Gemini response (contains "- Item, Quantity, RM")
        if (text.includes('RM') && text.includes('each')) {
            console.log('Detected structured Gemini response, parsing...');
            return this.parseStructuredResponse(text);
        }
        
        // Otherwise, parse as raw voice input
        const lowerText = text.toLowerCase();
        
        // Get menu from prompt (cached)
        const menuItems = this.buildMenuCache();
        
        if (Object.keys(menuItems).length === 0) {
            console.log('No menu items found in prompt');
            return orders;
        }
        
        // Extract quantities
        const wordToNum = {
            'satu': 1, 'dua': 2, 'tiga': 3, 'empat': 4, 'lima': 5,
            'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5,
            'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10
        };

        const quantities = [];
        const quantityRegex = /\b(satu|dua|tiga|empat|lima|one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b/g;

        for (const match of lowerText.matchAll(quantityRegex)) {
            const rawToken = match[1] || match[0];
            const raw = rawToken.toLowerCase();
            const idx = match.index !== undefined ? match.index : lowerText.indexOf(rawToken.toLowerCase());
            if (idx === -1) {
                continue;
            }

            const prevChar = lowerText[idx - 1] || ' ';
            const nextChar = lowerText[idx + raw.length] || ' ';
            if (/^\d+$/.test(raw)) {
                if (prevChar === '.' || nextChar === '.') {
                    continue;
                }
            }

            const contextStart = Math.max(0, idx - 12);
            const contextEnd = Math.min(lowerText.length, idx + raw.length + 12);
            const context = lowerText.slice(contextStart, contextEnd);
            if (/quantity|base_price|modification|total/.test(context)) {
                continue;
            }

            const numeric = wordToNum[raw] !== undefined ? wordToNum[raw] : parseInt(raw, 10);
            quantities.push(Number.isFinite(numeric) && numeric > 0 ? numeric : 1);
        }

        // Find matching menu items
        let quantityIndex = 0;
        Object.keys(menuItems).forEach(itemKey => {
            const itemData = menuItems[itemKey];
            const found = itemData.keywords.some(keyword => 
                lowerText.includes(keyword.toLowerCase())
            );
            
            if (found) {
                orders.push({
                    item: itemData.name,
                    price: itemData.price,
                    quantity: quantities[quantityIndex] || 1
                });
                quantityIndex++;
            }
        });
        
        return orders;
    }
    
    parseStructuredResponse(text) {
        const orders = [];
        console.log('Parsing structured response:', text);
        
        // Match lines like "- Teh ais, 1, RM3.00 each"
        const itemMatches = text.match(/^-\s*([^,]+),\s*(\d+),\s*RM(\d+\.?\d*)\s*each/gm);
        
        if (itemMatches) {
            itemMatches.forEach(match => {
                const parts = match.match(/^-\s*([^,]+),\s*(\d+),\s*RM(\d+\.?\d*)\s*each/);
                if (parts) {
                    const itemName = parts[1].trim();
                    const quantity = parseInt(parts[2]);
                    const price = parseFloat(parts[3]);
                    
                    console.log('Extracted from structured response:', itemName, quantity, price);
                    
                    orders.push({
                        item: itemName,
                        price: price,
                        quantity: quantity
                    });
                }
            });
        }
        
        console.log('Final parsed orders from structured response:', orders);
        return orders;
    }

    processPartialOrders(transcription) {
        this.recordDebug('partial_skipped', { length: transcription.length });
    }

    dispatchItemsToPOS(items = []) {
        if (!Array.isArray(items) || items.length === 0) {
            return 0;
        }

        let dispatchedCount = 0;

        items.forEach(item => {
            const normalizedName = this.normalizeItemName(item.name);
            if (!normalizedName) {
                return;
            }

            const key = normalizedName.toLowerCase();
            const price = Number(item.price) || 0;
            const targetQuantity = Math.max(0, Number(item.quantity) || 0);
            const previousQuantity = this.partialOrderState.get(key) || 0;
            const delta = targetQuantity - previousQuantity;

            if (delta > 0) {
                const message = {
                    type: 'ADD_ITEM',
                    data: {
                        name: normalizedName,
                        price,
                        quantity: delta
                    }
                };
                this.posQueue.enqueue(message);
                this.partialOrderState.set(key, previousQuantity + delta);
                dispatchedCount += delta;
                recordEvent('pos_dispatch', { name: normalizedName, quantity: delta });
                if (this.lastInputTimestamp) {
                    const latency = this.getTimestamp() - this.lastInputTimestamp;
                    if (latency >= 0 && latency < 10000) {
                        addLatencySample(latency);
                    }
                }
            } else if (delta < 0) {
                console.log('ℹ️ Quantity for ' + normalizedName + ' reduced from ' + previousQuantity + ' to ' + targetQuantity + '. No automatic adjustment sent.');
                this.partialOrderState.set(key, targetQuantity);
            }
        });

        if (dispatchedCount > 0) {
            logMetricsThrottled();
        }

        return dispatchedCount;
    }

    async loadConfig() {
        try {
            this.updateStatus('Loading configuration...');
            const response = await fetch('/api/config');
            const config = await response.json();
            
            this.apiKey = config.apiKey;
            this.endpoint = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${this.apiKey}`;
            
            if (this.apiKey && this.apiKey !== 'your_api_key_here') {
                this.connectToGemini();
            } else {
                this.updateStatus('Please configure your Google API key in the .env file', true);
            }
        } catch (error) {
            this.updateStatus('Failed to load configuration: ' + error.message, true);
        }
    }
    
    initializeElements() {
        this.startBtn = document.getElementById('startBtn');
        this.stopBtn = document.getElementById('stopBtn');
        this.clearBtn = document.getElementById('clearBtn');
        this.promptInput = document.getElementById('promptInput');
        this.status = document.getElementById('statusText');
        this.connectionStatus = document.getElementById('connectionStatus');
        this.transcription = document.getElementById('transcription');
        
        this.startBtn.addEventListener('click', () => this.startRecording());
        this.stopBtn.addEventListener('click', () => this.stopRecording());
        this.clearBtn.addEventListener('click', () => this.clearTranscription());
        
        this.lastPrompt = '';
        this.promptInput.addEventListener('input', () => this.handlePromptChange());
    }
    
    handlePromptChange() {
        const currentPrompt = this.promptInput.value.trim();
        this.invalidateMenuCache();
        if (this.isConnected && currentPrompt !== this.lastPrompt) {
            this.updateStatus('Prompt changed. Click "Start Recording" to apply new instructions.');
        }
    }
    
    updateStatus(message, isError = false) {
        this.status.textContent = message;
        if (isError) {
            this.status.style.color = '#ff6b6b';
        } else {
            this.status.style.color = 'white';
        }
        console.log(message);
    }
    
    updateConnectionStatus(status) {
        this.connectionStatus.className = `connection-status ${status}`;
    }
    
    connectToGemini() {
        this.updateStatus('Connecting to Gemini Live API...');
        this.updateConnectionStatus('connecting');
        
        this.ws = new WebSocket(this.endpoint);
        
        this.ws.onopen = () => {
            console.log('Connected to Gemini Live API');
            this.updateConnectionStatus('connected');
            this.sendConfiguration();
        };
        
        this.ws.onmessage = async (event) => {
            try {
                let messageText;
                
                if (event.data instanceof Blob) {
                    messageText = await event.data.text();
                } else {
                    messageText = event.data;
                }
                
                const message = JSON.parse(messageText);
                this.handleGeminiMessage(message);
            } catch (error) {
                console.error('Error parsing message:', error);
            }
        };
        
        this.ws.onerror = (error) => {
            console.error('WebSocket error:', error);
            this.updateStatus('Connection error occurred', true);
            this.updateConnectionStatus('disconnected');
        };
        
        this.ws.onclose = (event) => {
            console.log('WebSocket closed:', event.code, event.reason);
            this.updateStatus(`Connection closed: ${event.reason || 'Unknown reason'}`, true);
            this.updateConnectionStatus('disconnected');
            this.isConnected = false;
        };
    }
    
    sendConfiguration() {
        const userPrompt = this.promptInput.value.trim();
        
        const config = {
            setup: {
                model: this.model,
                generationConfig: {
                    responseModalities: ["TEXT"]
                }
            }
        };
        
        if (userPrompt) {
            config.setup.systemInstruction = {
                parts: [{
                    text: `${userPrompt}\n\nPlease respond to the user's voice input according to the instruction above. Be concise and helpful.`
                }]
            };
        } else {
            config.setup.systemInstruction = {
                parts: [{
                    text: "You are a voice transcription assistant. Simply transcribe what the user says clearly and accurately."
                }]
            };
        }
        
        console.log('Sending configuration:', config);
        this.ws.send(JSON.stringify(config));
    }
    
    handleGeminiMessage(message) {
        console.log('Received message:', message);
        
        if (message.setupComplete) {
            this.isConnected = true;
            this.updateStatus('✅ Ready to record! Click "Start Recording"');
            
        } else if (message.serverContent) {
            console.log('Server content:', message.serverContent);
            
            // Handle transcription from input
            if (message.serverContent.inputTranscription) {
                const inputTurn = message.serverContent.inputTranscription;
                const transcript = inputTurn.text;
                const isFinal = Boolean(inputTurn.isFinal || inputTurn.eventType === 'FINAL' || inputTurn.final);
                console.log('Input transcription found:', transcript);
                if (transcript) {
                    this.appendTranscription(transcript, { source: 'input', isFinal });
                }
            }
            
            // Handle model response
            if (message.serverContent.modelTurn) {
                const turn = message.serverContent.modelTurn;
                console.log('Model turn found:', turn);
                if (turn.parts) {
                    turn.parts.forEach(part => {
                        if (part.text) {
                            console.log('Model response text:', part.text);
                            this.appendTranscription(part.text, { source: 'model', isFinal: true });
                        }
                    });
                }
            }
        }
    }
    
    appendTranscription(text, options = {}) {
        const cleanText = text.trim();
        if (!cleanText) return;

        const { source = 'model', isFinal = false } = options;

        const currentContent = this.transcription.innerHTML;
        if (currentContent.includes('Your transcription will appear here...')) {
            this.transcription.innerHTML = cleanText;
        } else {
            this.transcription.innerHTML += ' ' + cleanText;
        }

        if (source === 'input') {
            this.userTranscription = `${this.userTranscription} ${cleanText}`.trim();
            this.lastInputTimestamp = this.getTimestamp();
            this.processTranscriptChunk(cleanText, { isFinal, source }).catch(error => {
                console.error('Partial processing error:', error);
            });
        }

        // Store full transcription for processing
        this.fullTranscription = this.transcription.textContent || this.transcription.innerText;
        this.logThrottled('transcriptionSummary', `Transcription length: ${this.fullTranscription.length} chars`, 3000);

        // If transcription contains a complete JSON code block, process the order
        const jsonBlocks = this.fullTranscription.match(/```json[\s\S]*?```/g);
        if (jsonBlocks && jsonBlocks.length > 0) {
            this.processCompleteOrder(jsonBlocks[jsonBlocks.length - 1]);
        }

        this.transcription.scrollTop = this.transcription.scrollHeight;
    }
    
    async startRecording() {
        const currentPrompt = this.promptInput.value.trim();
        
        // Check if we need to reconnect due to prompt change
        if (this.isConnected && currentPrompt !== this.lastPrompt) {
            this.updateStatus('Reconnecting with new prompt...');
            this.ws.close();
            this.isConnected = false;
            // Wait a moment for the connection to close
            await new Promise(resolve => setTimeout(resolve, 500));
            this.connectToGemini();
            // Wait for connection to be established
            while (!this.isConnected) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }
        
        if (!this.isConnected) {
            this.updateStatus('Please wait for connection to be established', true);
            return;
        }
        
        this.recordDebug('start_recording', { promptChanged: currentPrompt !== this.lastPrompt });

        // Update the last prompt and reset transcription tracking
        this.lastPrompt = currentPrompt;
        this.fullTranscription = '';
        this.userTranscription = '';
        this.orderProcessed = false;
        this.partialOrderState = new Map();
        this.lastProcessedSignature = null;
        this.buildMenuCache(true);
        resetDecider();
        recordEvent('record_start');

        try {
            this.audioStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    sampleRate: 16000,
                    channelCount: 1,
                    echoCancellation: true,
                    noiseSuppression: true
                }
            });
            
            this.audioContext = new (window.AudioContext || window.webkitAudioContext)({
                sampleRate: 16000
            });
            this.source = this.audioContext.createMediaStreamSource(this.audioStream);
            this.processor = this.audioContext.createScriptProcessor(4096, 1, 1);
            
            this.processor.onaudioprocess = (event) => {
                if (this.isRecording) {
                    const inputBuffer = event.inputBuffer.getChannelData(0);
                    this.sendPCMAudio(inputBuffer);
                }
            };
            
            this.source.connect(this.processor);
            this.processor.connect(this.audioContext.destination);
            this.isRecording = true;
            
            this.startBtn.disabled = true;
            this.startBtn.classList.add('recording');
            this.stopBtn.disabled = false;
            this.updateStatus('🔴 Recording... Speak now!');
            
        } catch (error) {
            console.error('Error starting recording:', error);
            this.updateStatus('Error accessing microphone: ' + error.message, true);
            recordEvent('record_start_error', { message: String(error).slice(0, 200) });
        }
    }
    
    stopRecording() {
        if (this.isRecording) {
            this.recordDebug('stop_recording');
            this.isRecording = false;
            recordEvent('record_stop');
            
            if (this.processor) {
                this.processor.disconnect();
            }
            if (this.source) {
                this.source.disconnect();
            }
            if (this.audioContext) {
                this.audioContext.close();
            }
            
            if (this.audioStream) {
                this.audioStream.getTracks().forEach(track => track.stop());
            }
            
            this.startBtn.disabled = false;
            this.startBtn.classList.remove('recording');
            this.stopBtn.disabled = true;
            this.updateStatus('Recording stopped. Ready to record again.');
        }
    }
    
    sendPCMAudio(audioBuffer) {
        if (!this.isConnected || !this.ws) return;
        
        try {
            const pcmData = new Int16Array(audioBuffer.length);
            for (let i = 0; i < audioBuffer.length; i++) {
                pcmData[i] = Math.max(-32768, Math.min(32767, audioBuffer[i] * 32768));
            }
            
            const uint8Array = new Uint8Array(pcmData.buffer);
            const base64Audio = btoa(String.fromCharCode(...uint8Array));
            
            const audioMessage = {
                realtimeInput: {
                    mediaChunks: [{
                        mimeType: "audio/pcm;rate=16000",
                        data: base64Audio
                    }]
                }
            };
            
            this.ws.send(JSON.stringify(audioMessage));
            
        } catch (error) {
            console.error('Error sending PCM audio:', error);
            this.updateStatus('Error sending audio: ' + error.message, true);
        }
    }
    
    clearTranscription() {
        this.transcription.innerHTML = '<em>Your transcription will appear here...</em>';
        this.fullTranscription = '';
        this.userTranscription = '';
        this.partialOrderState = new Map();
        this.orderProcessed = false;
        this.lastInputTimestamp = 0;
        this.lastProcessedSignature = null;
        resetDecider();
        recordEvent('transcription_cleared');
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.voiceApp = new SimpleVoiceToText();
});
