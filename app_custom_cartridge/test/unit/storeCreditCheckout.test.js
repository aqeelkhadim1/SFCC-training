'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const custom = path.resolve(__dirname, '../../cartridges/app_custom_cartridge/cartridge');
const base = path.resolve(__dirname, '../../../storefront-reference-architecture-master/cartridges/app_storefront_base/cartridge');
const cardMethod = { ID: 'CREDIT_CARD', paymentProcessor: { ID: 'BASIC_CREDIT' } };
const creditMethod = { ID: 'STORE_CREDIT', paymentProcessor: { ID: 'STORE_CREDIT_PROCESSOR' } };
const fraudPassed = { status: 'success' };

class Money {
    constructor(value, currencyCode = 'USD') {
        this.value = Number(value.toFixed(2));
        this.currencyCode = currencyCode;
        this.available = true;
    }

    compareTo(other) {
        assert.equal(this.currencyCode, other.currencyCode);
        return Math.sign(this.value - other.value);
    }

    subtract(other) {
        assert.equal(this.currencyCode, other.currencyCode);
        return new Money(this.value - other.value, this.currencyCode);
    }

    add(other) {
        assert.equal(this.currencyCode, other.currencyCode);
        return new Money(this.value + other.value, this.currencyCode);
    }
}

class LineItemContainer {
    getPaymentInstruments(method) {
        const items = this.paymentInstruments.filter((instrument) => instrument.paymentMethod === method);
        return {
            length: items.length,
            iterator() {
                let index = 0;
                return { hasNext: () => index < items.length, next: () => items[index++] };
            }
        };
    }

    createPaymentInstrument(method, amount) {
        const instrument = {
            paymentMethod: method,
            getPaymentMethod: () => method,
            creditCardType: 'Visa',
            paymentTransaction: {
                amount,
                setAmount(value) { this.amount = value; },
                setTransactionID(value) { this.transactionID = value; },
                setPaymentProcessor(value) { this.paymentProcessor = value; }
            }
        };
        this.paymentInstruments.push(instrument);
        return instrument;
    }

    removePaymentInstrument(instrument) {
        this.paymentInstruments.splice(this.paymentInstruments.indexOf(instrument), 1);
    }

    removeAllPaymentInstruments() {
        this.paymentInstruments.length = 0;
    }
}

class Basket extends LineItemContainer {}

function fixture(balance = 70, total = 100) {
    const profile = { customerNo: 'customer-1', custom: { storeCreditBalance: balance } };
    const customer = { authenticated: true, registered: true, profile };
    const request = { custom: {} };
    const privacy = new Map();
    const req = { currentCustomer: { raw: customer }, session: { privacyCache: privacy }, geolocation: { countryCode: 'US' }, locale: { id: 'default' } };
    const checkoutStatus = { created: 0, placed: 1, failed: 2 };
    const card = { cardType: 'Visa' };
    const calls = { cardAmounts: [], authorizations: [], loyalty: 0 };
    const options = { creditEnabled: true, cardLimit: Infinity, failPlacement: false, loyaltyEnabled: false };
    const address = {
        firstName: 'Jane', lastName: 'Shopper', address1: '12 Main Street', address2: '',
        city: 'Boston', postalCode: '02101', stateCode: 'MA', countryCode: { value: 'US' }, phone: '555-0100'
    };
    for (const field of Object.keys(address)) {
        const setter = `set${field[0].toUpperCase()}${field.slice(1)}`;
        address[setter] = function (next) { this[field] = field === 'countryCode' ? { value: next } : next; };
    }

    const billingForm = {
        addressFields: {
            firstName: { value: 'Jane' }, lastName: { value: 'Shopper' }, address1: { value: '12 Main Street' },
            address2: { value: '' }, city: { value: 'Boston' }, postalCode: { value: '02101' },
            states: { stateCode: { value: 'MA' } }, country: { value: 'US' }
        },
        contactInfoFields: { phone: { value: '555-0100' } }, subscribe: { checked: false }
    };
    const basket = Object.assign(new Basket(), {
        UUID: 'basket-1', customerNo: profile.customerNo, currencyCode: 'USD', customerEmail: 'shopper@example.com',
        totalGrossPrice: new Money(total), totalNetPrice: new Money(total), billingAddress: address,
        paymentInstruments: [], shipments: [{}], custom: {}
    });
    let order;
    let transactionDepth = 0;
    const status = (error = false) => ({ isError: () => error });
    const processors = {};
    const dependencies = {
        server: { forms: { getForm: () => billingForm } },
        'dw/order/Basket': Basket,
        'dw/order/PaymentInstrument': { METHOD_CREDIT_CARD: cardMethod.ID, METHOD_GIFT_CERTIFICATE: 'GIFT_CERTIFICATE' },
        'dw/order/PaymentMgr': {
            getPaymentMethod(id) { return id === cardMethod.ID ? cardMethod : creditMethod; },
            getPaymentCard: (type) => type === card.cardType ? card : null,
            getApplicablePaymentMethods(shopper, country, amount) {
                const methods = amount <= options.cardLimit ? [cardMethod] : [];
                if (options.creditEnabled) methods.push(creditMethod);
                return Object.assign(methods, { contains: (method) => methods.includes(method) });
            }
        },
        'dw/system/HookMgr': {
            hasHook: (hook) => Object.hasOwn(processors, hook),
            callHook(hook, action, ...args) {
                if (action === 'Authorize') {
                    calls.authorizations.push([args[1].paymentMethod, args[1].paymentTransaction.amount.value]);
                }
                return processors[hook][action](...args);
            }
        },
        'dw/order/Order': { ORDER_STATUS_CREATED: checkoutStatus.created, CONFIRMATION_STATUS_CONFIRMED: 'confirmed', EXPORT_STATUS_READY: 'ready' },
        'dw/order/OrderMgr': {
            createOrder(current) {
                order = Object.assign(new LineItemContainer(), current, {
                    orderNo: 'order-1', status: { value: checkoutStatus.created }, paymentInstruments: current.paymentInstruments.slice(),
                    setConfirmationStatus(value) { this.confirmationStatus = value; },
                    setExportStatus(value) { this.exportStatus = value; }
                });
                return order;
            },
            placeOrder(current) {
                assert.ok(transactionDepth > 0);
                assert.equal(current.status.value, checkoutStatus.created);
                current.status.value = checkoutStatus.placed;
                return status(options.failPlacement);
            },
            failOrder(current) {
                current.status.value = checkoutStatus.failed;
                return status();
            }
        },
        'dw/system/Transaction': {
            wrap(callback) {
                const previousBalance = profile.custom.storeCreditBalance;
                const previousStatus = order && order.status.value;
                transactionDepth += 1;
                try {
                    return callback();
                } catch (error) {
                    profile.custom.storeCreditBalance = previousBalance;
                    if (order && previousStatus !== undefined) order.status.value = previousStatus;
                    throw error;
                } finally {
                    transactionDepth -= 1;
                }
            }
        },
        'dw/system/Logger': { error() {} },
        'dw/system/Site': { current: { defaultCurrency: 'USD' } },
        'dw/value/Money': Money,
        'dw/web/Resource': { msg: (key) => key },
        'dw/web/URLUtils': { https: (route) => route },
        'dw/crypto/MessageDigest': class { digestBytes(bytes) { return bytes.value; } },
        'dw/crypto/Encoding': { toHex: (value) => value },
        'dw/util/Bytes': class { constructor(value) { this.value = value; } },
        'dw/util/Locale': { getLocale: () => ({ country: 'US' }) },
        'dw/util/StringUtils': { formatMoney: (money) => `$${money.value.toFixed(2)}` },
        '*/cartridge/scripts/util/collections': {
            find: (items, callback) => items.find(callback) || null
        },
        '*/cartridge/scripts/helpers/emailHelpers': { validateEmail: (email) => Boolean(email) },
        '*/cartridge/scripts/helpers/basketValidationHelpers': { validateProducts: () => ({ error: false }) },
        '*/cartridge/scripts/formErrors': { getFormErrors: (form) => form.errors || {} },
        '*/cartridge/scripts/helpers/hooks': () => {},
        '*/cartridge/models/account': class {},
        '*/cartridge/models/order': class { constructor(current) { this.totals = new Totals(current); } },
        '*/cartridge/scripts/helpers/basketCalculationHelpers': { calculateTotals() {} },
        '*/cartridge/scripts/helpers/orderGiftWrapping': { getAdjustment: () => null },
        '*/cartridge/scripts/helpers/loyalty': {
            getRedemptionAdjustments: () => [],
            isZeroPayable: (current) => current.totalGrossPrice.value === 0,
            getCheckoutState: () => null,
            isLoyaltyCustomer: () => options.loyaltyEnabled,
            getPreferences: () => ({ enabled: true }),
            recordOrderPoints() {
                assert.ok(transactionDepth > 0);
                calls.loyalty += 1;
            }
        }
    };

    function load(root, relative, superModule) {
        const source = fs.readFileSync(path.join(root, relative + '.js'), 'utf8');
        const module = { exports: {}, superModule };
        new Function('require', 'module', 'exports', 'customer', 'request', source)(
            (name) => dependencies[name], module, module.exports, customer, request
        );
        return module.exports;
    }

    const nativeCollections = load(base, 'scripts/util/collections');
    Object.assign(dependencies['*/cartridge/scripts/util/collections'], {
        first: nativeCollections.first,
        forEach: nativeCollections.forEach
    });
    dependencies['*/cartridge/scripts/helpers/storeCredit'] = load(custom, 'scripts/helpers/storeCredit');
    const nativeCheckout = load(base, 'scripts/checkout/checkoutHelpers');
    const checkout = load(custom, 'scripts/checkout/checkoutHelpers', nativeCheckout);
    const formatMoney = dependencies['dw/util/StringUtils'].formatMoney;
    const Totals = load(custom, 'models/totals', function (current) {
        this.grandTotal = formatMoney(current.totalGrossPrice);
        const adjustments = dependencies['*/cartridge/scripts/helpers/loyalty'].getRedemptionAdjustments(current);
        const discount = adjustments.reduce((value, adjustment) => value - adjustment.price.value, current.otherDiscount || 0);
        this.orderLevelDiscountTotal = { value: discount, formatted: formatMoney(new Money(discount)) };
    });
    processors['app.payment.processor.store_credit_processor'] = load(custom, 'scripts/hooks/payment/processor/store_credit');
    processors['app.payment.processor.basic_credit'] = load(base, 'scripts/hooks/payment/processor/basic_credit');
    cardMethod.getApplicablePaymentCards = (shopper, country, amount) => {
        calls.cardAmounts.push(amount);
        return { contains: (candidate) => amount <= options.cardLimit && candidate === card };
    };

    return {
        basket, req, customer, profile, privacy, request, checkout, billingForm, options, calls, checkoutStatus,
        totals: (container = basket) => new Totals(container),
        calculateWithLoyalty(points) {
            basket.custom.loyaltyPointsToRedeem = points;
            basket.totalGrossPrice = new Money(total - points);
            const adjustments = [{}];
            Object.assign(dependencies['*/cartridge/scripts/helpers/loyalty'], {
                getRedemptionAdjustments: () => adjustments,
                removeRedemptionAdjustments() { adjustments.length = 0; }
            });
            Object.assign(dependencies['*/cartridge/scripts/helpers/orderGiftWrapping'], {
                prepareCalculation() {}, finalizeCalculation() {}
            });
            dependencies['dw/order/TaxMgr'] = { TAX_POLICY_GROSS: 'gross', getTaxationPolicy: () => 'net' };
            const calculation = load(custom, 'scripts/helpers/basketCalculationHelpers', {
                calculateTotals(current) {
                    const selected = current.custom.loyaltyPointsToRedeem;
                    if (selected) adjustments.push({ price: new Money(-selected) });
                    current.totalGrossPrice = new Money(total - selected);
                }
            });
            calculation.calculateTotals(basket);
            return adjustments.length;
        },
        submitCard() {
            basket.createPaymentInstrument(cardMethod.ID, basket.totalGrossPrice);
            assert.equal(checkout.calculatePaymentTransaction(basket).error, false);
            const credit = new Totals(basket).storeCredit;
            checkout.confirmPayment(req, basket, credit && credit.value, credit && credit.remainingValue);
        },
        beginPlacement() {
            request.custom = {};
            checkout.captureRedemption(basket);
            return checkout.validatePayment(req, basket);
        },
        createOrder() {
            assert.equal(checkout.calculatePaymentTransaction(basket).error, false);
            return checkout.createOrder(basket);
        }
    };
}

test('Store Credit keeps priority when the selected loyalty exceeds the remainder', () => {
    for (const balance of [7, 20]) {
        const f = fixture(balance, 10);
        assert.equal(f.calculateWithLoyalty(10), 0);
        assert.equal(f.basket.custom.loyaltyPointsToRedeem, 0);
        assert.equal(f.basket.totalGrossPrice.value, 10);
        assert.equal(f.totals().storeCredit.value, Math.min(balance, 10));
        assert.equal(f.totals().storeCredit.remainingValue, Math.max(10 - balance, 0));
        assert.equal(f.profile.custom.storeCreditBalance, balance);
    }
});

test('loyalty can reduce or clear the remainder after partial Store Credit', () => {
    const f = fixture(70, 100);
    for (const [points, remaining] of [[20, 10], [30, 0]]) {
        assert.equal(f.calculateWithLoyalty(points), 1);
        assert.equal(f.basket.custom.loyaltyPointsToRedeem, points);
        assert.equal(f.basket.totalGrossPrice.value, 100 - points);
        const totals = f.totals();
        assert.equal(totals.storeCredit.value, 70);
        assert.equal(totals.storeCredit.remainingValue, remaining);
        assert.equal(totals.cardPaymentRequired, remaining > 0);
    }
});

test('the order summary uses the discounted total for the amount payable', () => {
    const f = fixture(142, 359);
    f.calculateWithLoyalty(100);
    const totals = f.totals();
    assert.equal(totals.grandTotal, '$259.00');
    assert.equal(totals.loyaltyDiscount, '$-100.00');
    assert.equal(totals.otherOrderDiscount.value, 0);
    assert.equal(totals.storeCredit.applied, '$142.00');
    assert.equal(totals.storeCredit.remaining, '$117.00');
    f.submitCard();
    assert.equal(f.basket.paymentInstruments[0].paymentTransaction.amount.value, 117);
});

test('full Store Credit coverage reports the projected wallet balance', () => {
    const f = fixture(300, 259);
    const totals = f.totals();
    assert.equal(totals.storeCredit.applied, '$259.00');
    assert.equal(totals.storeCredit.remaining, '$0.00');
    assert.equal(totals.storeCredit.balanceAfterPayment, '$41.00');
    assert.equal(totals.cardPaymentRequired, false);
});

test('basket calculation retains loyalty redemption when Store Credit is unavailable', () => {
    const f = fixture(20, 10);
    f.options.creditEnabled = false;
    assert.equal(f.calculateWithLoyalty(10), 1);
    assert.equal(f.basket.custom.loyaltyPointsToRedeem, 10);
    assert.equal(f.basket.totalGrossPrice.value, 0);
    assert.equal(f.totals().storeCredit, null);
});

test('split payment keeps the grand total and authorizes $70 Store Credit plus $30 on the card', () => {
    const f = fixture();
    f.options.cardLimit = 35;
    f.options.loyaltyEnabled = true;
    assert.deepEqual(f.totals().storeCredit, { value: 70, remainingValue: 30, applied: '$70.00', remaining: '$30.00' });
    assert.equal(f.totals().cardPaymentRequired, true);
    f.submitCard();
    assert.equal(f.basket.paymentInstruments[0].paymentTransaction.amount.value, 30);
    assert.equal(f.basket.paymentInstruments.length, 1);

    assert.equal(f.beginPlacement().error, false);
    const order = f.createOrder();
    assert.equal(order.totalGrossPrice.value, 100);
    assert.deepEqual(f.calls.cardAmounts, [30]);
    assert.ok(!f.checkout.handlePayments(order, order.orderNo).error);
    assert.deepEqual(f.calls.authorizations, [['CREDIT_CARD', 30], ['STORE_CREDIT', 70]]);
    assert.equal(f.profile.custom.storeCreditBalance, 70);
    assert.equal(f.checkout.placeOrder(order, fraudPassed).error, false);
    assert.equal(f.profile.custom.storeCreditBalance, 0);
    assert.deepEqual(f.totals(order).storeCredit, { value: 70, remainingValue: 30, applied: '$70.00', remaining: '$30.00' });
    assert.equal(f.calls.loyalty, 1);
    assert.equal(f.checkout.placeOrder(order, fraudPassed).error, true);
    assert.equal(f.calls.loyalty, 1);
});

test('full coverage validates billing, clears a stale card and preserves unused credit', () => {
    const f = fixture(120);
    f.basket.createPaymentInstrument(cardMethod.ID, new Money(100));
    assert.equal(f.totals().cardPaymentRequired, false);
    assert.equal(f.totals().noPaymentRequired, false);
    assert.equal(f.beginPlacement().error, true);
    f.billingForm.contactInfoFields.errors = { phone: 'Phone is required' };
    assert.equal(f.checkout.submitNoPayment(f.req, f.basket).error, true);
    delete f.billingForm.contactInfoFields.errors;
    assert.equal(f.checkout.submitNoPayment(f.req, f.basket).error, false);

    assert.equal(f.beginPlacement().error, false);
    const order = f.createOrder();
    assert.deepEqual(order.paymentInstruments.map((instrument) => instrument.paymentMethod), ['STORE_CREDIT']);
    assert.ok(!f.checkout.handlePayments(order, order.orderNo).error);
    assert.equal(f.checkout.placeOrder(order, fraudPassed).error, false);
    assert.equal(f.profile.custom.storeCreditBalance, 20);
});

test('guest, missing balance, disabled method, wrong customer and another currency keep the native card path', () => {
    for (const scenario of ['guest', 'no balance', 'disabled method', 'other customer', 'other currency']) {
        const f = fixture();
        if (scenario === 'guest') f.customer.authenticated = false;
        if (scenario === 'no balance') delete f.profile.custom.storeCreditBalance;
        if (scenario === 'disabled method') f.options.creditEnabled = false;
        if (scenario === 'other customer') f.basket.customerNo = 'customer-2';
        if (scenario === 'other currency') {
            f.basket.currencyCode = 'EUR';
            f.basket.totalGrossPrice = new Money(100, 'EUR');
        }
        assert.equal(f.totals().storeCredit, null, scenario);
        assert.equal(f.totals().cardPaymentRequired, true, scenario);
        f.submitCard();
        assert.equal(f.basket.paymentInstruments[0].paymentTransaction.amount.value, 100, scenario);
    }
});

test('a genuine zero total retains billing-only checkout without an instrument or debit', () => {
    const f = fixture(70, 0);
    assert.equal(f.totals().noPaymentRequired, true);
    assert.equal(f.totals().storeCredit, null);
    assert.equal(f.checkout.submitNoPayment(f.req, f.basket).error, false);
    assert.equal(f.beginPlacement().error, false);
    const order = f.createOrder();
    assert.deepEqual(order.paymentInstruments, []);
    assert.equal(f.checkout.handlePayments(order, order.orderNo).error, false);
    assert.equal(f.profile.custom.storeCreditBalance, 70);
});

test('recalculation changes the displayed split and rejects a stale Place Order request', () => {
    const f = fixture();
    f.submitCard();
    f.basket.totalGrossPrice = new Money(65.27);
    assert.deepEqual(f.totals().storeCredit, { value: 65.27, remainingValue: 0, applied: '$65.27', remaining: '$0.00', balanceAfterPayment: '$4.73' });
    assert.equal(f.totals().cardPaymentRequired, false);
    assert.equal(f.beginPlacement().error, true);
    assert.equal(f.checkout.getPlaceOrderError({ error: true }).redirectUrl, 'Checkout-Begin');
    assert.equal(f.checkout.submitNoPayment(f.req, f.basket).error, false);
    assert.equal(f.beginPlacement().error, false);
});

test('billing confirms the Store Credit amount shown on the payment response', () => {
    const f = fixture();
    f.basket.createPaymentInstrument(cardMethod.ID, new Money(30));
    const shownCredit = f.totals().storeCredit;
    f.profile.custom.storeCreditBalance = 60;
    f.checkout.confirmPayment(f.req, f.basket, shownCredit.value, shownCredit.remainingValue);
    assert.equal(f.beginPlacement().error, true);
    assert.equal(f.checkout.getPlaceOrderError({ error: true }).redirectUrl, 'Checkout-Begin');
});

test('a balance change after authorization blocks the debit and fails the order', () => {
    const f = fixture();
    f.submitCard();
    assert.equal(f.beginPlacement().error, false);
    const order = f.createOrder();
    assert.ok(!f.checkout.handlePayments(order, order.orderNo).error);
    f.profile.custom.storeCreditBalance = 40;
    assert.equal(f.checkout.placeOrder(order, fraudPassed).error, true);
    assert.equal(f.profile.custom.storeCreditBalance, 40);
    assert.equal(order.status.value, f.checkoutStatus.failed);
});

test('native card authorization failure fails the split order without debiting Store Credit', () => {
    const f = fixture();
    f.submitCard();
    assert.equal(f.beginPlacement().error, false);
    const order = f.createOrder();
    order.getPaymentInstruments(cardMethod.ID).iterator().next().paymentTransaction.setTransactionID = () => {
        throw new Error('Card authorization failed');
    };
    assert.equal(f.checkout.handlePayments(order, order.orderNo).error, true);
    assert.equal(order.status.value, f.checkoutStatus.failed);
    assert.equal(f.profile.custom.storeCreditBalance, 70);
});

test('failed placement rolls back the Store Credit debit', () => {
    const f = fixture(100);
    assert.equal(f.checkout.submitNoPayment(f.req, f.basket).error, false);
    assert.equal(f.beginPlacement().error, false);
    const order = f.createOrder();
    assert.ok(!f.checkout.handlePayments(order, order.orderNo).error);
    f.options.failPlacement = true;
    assert.equal(f.checkout.placeOrder(order, fraudPassed).error, true);
    assert.equal(f.profile.custom.storeCreditBalance, 100);
    assert.equal(order.status.value, f.checkoutStatus.failed);
});
