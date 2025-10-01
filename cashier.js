class POSCashier {
    constructor() {
        this.items = [];
        this.salesHistory = [];
        this.totalSales = 0;
        this.totalOrders = 0;
        this.paidAmount = 0;
        // WebSocket for receiving orders from voice app
        this.webSocket = null;
        this.connectToWebSocket();
        
        this.updateDisplay();
        this.setupPushToTalk();
    }
    
    connectToWebSocket() {
        try {
            const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            this.webSocket = new WebSocket(`${protocol}//${window.location.host}`);
            
            this.webSocket.onopen = () => {
                console.log('POS connected to WebSocket');
                this.updateConnectionStatus(true);
            };
            
            this.webSocket.onmessage = (event) => {
                try {
                    console.log('=== POS RECEIVED MESSAGE ===');
                    console.log('Raw event data:', event.data);
                    const message = JSON.parse(event.data);
                    console.log('Parsed message:', message);
                    
                    if (message.type === 'ADD_ITEM') {
                        const { name, price, quantity } = message.data;
                        console.log('Adding item to POS:', name, price, quantity);
                        this.addItem(name, price, quantity);
                        this.showOrderNotification(name, quantity);
                        console.log('✅ Item added successfully');
                    } else {
                        console.log('Unknown message type:', message.type);
                    }
                } catch (error) {
                    console.error('❌ Error parsing WebSocket message:', error);
                }
            };
            
            this.webSocket.onclose = () => {
                console.log('POS WebSocket disconnected, attempting to reconnect...');
                this.updateConnectionStatus(false);
                setTimeout(() => this.connectToWebSocket(), 3000);
            };
            
            this.webSocket.onerror = (error) => {
                console.error('POS WebSocket error:', error);
                this.updateConnectionStatus(false);
            };
        } catch (error) {
            console.error('Failed to connect to WebSocket:', error);
            this.updateConnectionStatus(false);
        }
    }
    
    updateConnectionStatus(isConnected) {
        const statusElement = document.querySelector('.connection-dot');
        const statusText = document.querySelector('.header-info span');
        
        if (statusElement) {
            statusElement.style.backgroundColor = isConnected ? '#10b981' : '#ef4444';
        }
        
        if (statusText) {
            statusText.textContent = isConnected ? 'Connected' : 'Disconnected';
        }
    }
    
    showOrderNotification(itemName, quantity) {
        // Create and show a notification
        const notification = document.createElement('div');
        notification.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            background: linear-gradient(45deg, #10b981, #059669);
            color: white;
            padding: 1rem 1.5rem;
            border-radius: 0.5rem;
            box-shadow: 0 4px 12px rgba(16, 185, 129, 0.4);
            z-index: 1000;
            font-weight: bold;
            animation: slideIn 0.3s ease-out;
        `;
        
        notification.innerHTML = `
            <div style="display: flex; align-items: center; gap: 0.5rem;">
                <span>🛒</span>
                <span>Added: ${quantity}x ${itemName}</span>
            </div>
        `;
        
        // Add animation keyframes
        if (!document.querySelector('#notification-styles')) {
            const styles = document.createElement('style');
            styles.id = 'notification-styles';
            styles.textContent = `
                @keyframes slideIn {
                    from { transform: translateX(100%); opacity: 0; }
                    to { transform: translateX(0); opacity: 1; }
                }
                @keyframes slideOut {
                    from { transform: translateX(0); opacity: 1; }
                    to { transform: translateX(100%); opacity: 0; }
                }
            `;
            document.head.appendChild(styles);
        }
        
        document.body.appendChild(notification);
        
        // Remove notification after 3 seconds
        setTimeout(() => {
            notification.style.animation = 'slideOut 0.3s ease-in forwards';
            setTimeout(() => {
                if (notification.parentNode) {
                    notification.parentNode.removeChild(notification);
                }
            }, 300);
        }, 3000);
    }

    // Voice functionality
    setupPushToTalk() {
        this.voiceButton = document.getElementById('pushToTalkBtn');
        this.voiceStatusElement = document.getElementById('voiceStatus');
        this.clearCartBtn = document.getElementById('clearCartBtn');
        this.clearTranscriptionBtn = document.getElementById('clearTranscriptionBtn');

        if (!this.voiceButton) {
            return;
        }

        if (this.clearCartBtn) {
            this.clearCartBtn.addEventListener('click', () => clearAll());
        }

        this.voiceButton.disabled = true;
        if (this.clearTranscriptionBtn) {
            this.clearTranscriptionBtn.disabled = true;
        }
        this.voiceButton.classList.remove('recording');
        this.voiceButton.textContent = '🎤 Loading voice...';
        this.updateVoiceStatus('Loading voice model...');

        const ensureVoiceApp = () => {
            if (window.voiceApp) {
                this.voiceApp = window.voiceApp;
                this.attachPushToTalkHandlers();
                this.updateVoiceStatus('Idle');
                this.voiceButton.disabled = false;
                this.voiceButton.textContent = '🎤 Hold to Talk';
                if (this.clearTranscriptionBtn) {
                    this.clearTranscriptionBtn.disabled = false;
                }
            } else {
                setTimeout(ensureVoiceApp, 200);
            }
        };

        ensureVoiceApp();
    }

    attachPushToTalkHandlers() {
        const start = (event) => {
            event.preventDefault();
            this.startPushToTalk();
        };

        const stop = (event) => {
            event.preventDefault();
            this.stopPushToTalk();
        };

        this.voiceButton.addEventListener('mousedown', start);
        this.voiceButton.addEventListener('touchstart', start, { passive: false });
        window.addEventListener('mouseup', stop);
        window.addEventListener('touchend', stop);
        window.addEventListener('touchcancel', stop);
        this.voiceButton.addEventListener('mouseleave', stop);
        this.voiceButton.addEventListener('keydown', (event) => {
            if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                this.startPushToTalk();
            }
        });
        this.voiceButton.addEventListener('keyup', (event) => {
            if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                this.stopPushToTalk();
            }
        });
        this.voiceButton.addEventListener('contextmenu', (event) => event.preventDefault());

        if (this.clearTranscriptionBtn) {
            this.clearTranscriptionBtn.addEventListener('click', () => {
                if (this.voiceApp && typeof this.voiceApp.clearTranscription === 'function') {
                    this.voiceApp.clearTranscription();
                }
                this.updateVoiceStatus('Transcript cleared');
                setTimeout(() => this.updateVoiceStatus('Idle'), 800);
            });
        }
    }

    async startPushToTalk() {
        if (!this.voiceApp || this.voiceApp.isRecording) {
            return;
        }

        this.voiceButton.classList.add('recording');
        this.voiceButton.textContent = '🎤 Listening...';
        this.updateVoiceStatus('Listening...');

        try {
            await this.voiceApp.startRecording();
        } catch (error) {
            console.error('Failed to start push-to-talk recording:', error);
            this.updateVoiceStatus('Microphone error');
            this.voiceButton.classList.remove('recording');
            this.voiceButton.textContent = '🎤 Hold to Talk';
        }
    }

    stopPushToTalk() {
        if (!this.voiceApp) {
            return;
        }

        if (this.voiceApp.isRecording) {
            this.voiceApp.stopRecording();
            this.updateVoiceStatus('Processing...');
            setTimeout(() => this.updateVoiceStatus('Idle'), 800);
        } else {
            this.updateVoiceStatus('Idle');
        }

        this.voiceButton.classList.remove('recording');
        this.voiceButton.textContent = '🎤 Hold to Talk';
    }

    updateVoiceStatus(message) {
        if (this.voiceStatusElement) {
            this.voiceStatusElement.textContent = message;
        }
    }

    // Item management
    addItem(name, price, quantity = 1) {
        const existingItem = this.items.find(item => item.name === name);
        
        if (existingItem) {
            existingItem.quantity += quantity;
        } else {
            this.items.push({
                id: Date.now() + Math.random(),
                name,
                price,
                quantity
            });
        }
        
        this.updateDisplay();
    }

    removeItem(id) {
        this.items = this.items.filter(item => item.id !== id);
        this.updateDisplay();
    }

    updateQuantity(id, newQuantity) {
        if (newQuantity <= 0) {
            this.removeItem(id);
            return;
        }
        
        const item = this.items.find(item => item.id === id);
        if (item) {
            item.quantity = newQuantity;
            this.updateDisplay();
        }
    }

    clearAll() {
        this.items = [];
        this.paidAmount = 0;
        this.updateDisplay();
        if (this.voiceApp && typeof this.voiceApp.clearTranscription === 'function') {
            this.voiceApp.clearTranscription();
            this.updateVoiceStatus('Cart cleared');
        }
    }

    // Payment calculations
    addToPayment(digit) {
        this.paidAmount = this.paidAmount * 10 + parseInt(digit);
        this.updateDisplay();
    }

    clearPayment() {
        this.paidAmount = 0;
        this.updateDisplay();
    }

    getTotal() {
        return this.items.reduce((sum, item) => sum + (item.price * item.quantity), 0);
    }

    getChange() {
        return Math.max(0, this.paidAmount - this.getTotal());
    }

    // Sales completion
    async completeSale() {
        const total = this.getTotal();
        if (total <= 0 || this.items.length === 0) {
            alert('Cannot complete empty sale');
            return;
        }
        
        if (this.paidAmount < total) {
            alert('Insufficient payment');
            return;
        }

        try {
            // Save to database via API
            console.log('💾 Saving sale to database...');
            const response = await fetch('/api/complete-sale', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    items: this.items,
                    total: total
                })
            });
            
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }
            
            const result = await response.json();
            console.log('✅ Sale saved to database:', result);
            
            // Add to local sales history
            const sale = {
                id: Date.now(),
                timestamp: new Date().toLocaleTimeString('en-US', { 
                    hour: '2-digit', 
                    minute: '2-digit',
                    hour12: true 
                }),
                items: [...this.items],
                amount: total
            };
            
            this.salesHistory.unshift(sale);
            this.totalSales += total;
            this.totalOrders += 1;
            
            // Calculate change
            const change = this.paidAmount > total ? this.paidAmount - total : 0;
            
            // Clear current sale
            this.items = [];
            this.paidAmount = 0;
            
            this.updateDisplay();
            
            // Show completion message
            if (change > 0) {
                alert(`Sale completed! Change: $${change.toFixed(2)}`);
            } else {
                alert('Sale completed!');
            }
        } catch (error) {
            console.error('❌ Error saving sale:', error);
            alert('Error saving sale to database. Please try again.');
        }
    }

    // Display updates
    updateDisplay() {
        this.updateItemsList();
        this.updateTotals();
        this.updateCalculator();
        this.updateSalesHistory();
        this.updateHeader();
    }

    updateItemsList() {
        const itemsList = document.getElementById('itemsList');
        let emptyState = document.getElementById('emptyState');
        
        if (this.items.length === 0) {
            // Create empty state if it doesn't exist
            if (!emptyState) {
                emptyState = document.createElement('div');
                emptyState.id = 'emptyState';
                emptyState.className = 'empty-state';
                emptyState.innerHTML = '<p>No items added yet</p><p style="font-size: 0.875rem; margin-top: 0.25rem;">Use voice commands or manual entry</p>';
            }
            emptyState.style.display = 'flex';
            itemsList.innerHTML = '';
            itemsList.appendChild(emptyState);
            return;
        }
        
        if (emptyState) {
            emptyState.style.display = 'none';
        }
        itemsList.innerHTML = '';
        
        this.items.forEach(item => {
            const itemRow = document.createElement('div');
            itemRow.className = 'item-row';
            itemRow.onclick = () => this.removeItem(item.id);
            
            itemRow.innerHTML = `
                <div class="item-info">
                    <div class="item-name">${item.name}</div>
                    <div class="item-price">$${item.price.toFixed(2)} each</div>
                </div>
                <div class="item-controls">
                    <button class="quantity-btn minus" onclick="event.stopPropagation(); posSystem.updateQuantity(${item.id}, ${item.quantity - 1})">−</button>
                    <span class="quantity">${item.quantity}</span>
                    <button class="quantity-btn plus" onclick="event.stopPropagation(); posSystem.updateQuantity(${item.id}, ${item.quantity + 1})">+</button>
                    <div class="item-total">$${(item.price * item.quantity).toFixed(2)}</div>
                    <div style="color: #ef4444; margin-left: 0.5rem; font-weight: bold;">×</div>
                </div>
            `;
            
            itemsList.appendChild(itemRow);
        });
    }

    updateTotals() {
        const total = this.getTotal();
        document.getElementById('totalAmount').textContent = `$${total.toFixed(2)}`;
        
        const completeSaleBtn = document.getElementById('completeSaleBtn');
        completeSaleBtn.disabled = total <= 0;
    }

    updateCalculator() {
        const total = this.getTotal();
        const change = this.getChange();
        
        document.getElementById('calcAmount').textContent = total.toFixed(2);
        document.getElementById('paidAmount').textContent = this.paidAmount.toFixed(2);
        document.getElementById('changeAmount').textContent = change.toFixed(2);
    }

    updateSalesHistory() {
        const historyList = document.getElementById('historyList');
        
        if (this.salesHistory.length === 0) {
            historyList.innerHTML = `
                <div class="empty-state">
                    <p style="font-size: 0.875rem;">No sales yet today</p>
                </div>
            `;
            return;
        }
        
        historyList.innerHTML = '';
        
        this.salesHistory.forEach(sale => {
            const historyItem = document.createElement('div');
            historyItem.className = 'history-item';
            
            historyItem.innerHTML = `
                <div>
                    <div style="color: #d1d5db;">${sale.timestamp}</div>
                    <div style="font-size: 0.75rem; color: #9ca3af;">${sale.items.length} item${sale.items.length !== 1 ? 's' : ''}</div>
                </div>
                <div style="font-weight: 600; color: #10b981;">$${sale.amount.toFixed(2)}</div>
            `;
            
            historyList.appendChild(historyItem);
        });
    }

    updateHeader() {
        document.getElementById('totalSales').textContent = this.totalSales.toFixed(2);
        document.getElementById('totalOrders').textContent = this.totalOrders.toString();
        document.getElementById('dailyTotal').textContent = `$${this.totalSales.toFixed(2)}`;
    }

    // Manual item addition
    showAddItemForm() {
        document.getElementById('addItemForm').classList.add('show');
    }

    hideAddItemForm() {
        document.getElementById('addItemForm').classList.remove('show');
        document.getElementById('itemName').value = '';
        document.getElementById('itemPrice').value = '';
        document.getElementById('itemQuantity').value = '1';
    }

    addCustomItem() {
        const name = document.getElementById('itemName').value.trim();
        const price = parseFloat(document.getElementById('itemPrice').value);
        const quantity = parseInt(document.getElementById('itemQuantity').value) || 1;
        
        if (!name || isNaN(price) || price <= 0) {
            alert('Please enter valid item name and price');
            return;
        }
        
        this.addItem(name, price, quantity);
        this.hideAddItemForm();
    }
}

// Global functions for HTML onclick handlers
function clearAll() {
    if (confirm('Clear all items?')) {
        posSystem.clearAll();
    }
}

function addToPayment(digit) {
    posSystem.addToPayment(digit);
}

function clearPayment() {
    posSystem.clearPayment();
}

function completeSale() {
    posSystem.completeSale();
}

function toggleAddForm() {
    posSystem.showAddItemForm();
}

function cancelAddItem() {
    posSystem.hideAddItemForm();
}

function addCustomItem() {
    posSystem.addCustomItem();
}

// Initialize POS system
let posSystem;
document.addEventListener('DOMContentLoaded', () => {
    posSystem = new POSCashier();
    console.log('🚀 POS System initialized');
});