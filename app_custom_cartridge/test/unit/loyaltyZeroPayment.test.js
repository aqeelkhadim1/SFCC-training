'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const cartridge = path.resolve(__dirname, '../../cartridges/app_custom_cartridge/cartridge');
const base = path.resolve(__dirname, '../../../storefront-reference-architecture-master/cartridges/app_storefront_base/cartridge');

function load(root, file, mocks, globals = {}, superModule = undefined) {
    const module = { exports: {}, superModule };
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), {
        ...globals,
        module,
        exports: module.exports,
        require(id) {
            assert.ok(Object.hasOwn(mocks, id), `Unexpected dependency: ${id}`);
            return mocks[id];
        }
    }, { filename: file });
    return module.exports;
}

class Money {
    constructor(value) {
        this.available = value !== null;
        this.value = value;
        this.currencyCode = 'USD';
        this.decimalValue = { multiply: factor => ({ get: () => value * factor }) };
    }

    subtract(other) { return new Money(this.value - other.value); }

    compareTo(other) { return this.value - other.value; }
}

function MessageDigest(algorithm) {
    this.digestBytes = bytes => crypto.createHash(algorithm).update(bytes).digest();
}

MessageDigest.DIGEST_SHA_256 = 'SHA-256';

function Basket() {}

function makeCheckout({ registered = true, loyaltyEnabled = true } = {}) {
    const settings = { enableLoyaltyProgram: loyaltyEnabled, loyaltyPointsRedemptionRate: 1, minimumLoyaltyPointsRedemption: 1 };
    const shopper = {
        authenticated: registered,
        registered,
        wallet: ['saved-card'],
        profile: {
            customerNo: 'customer',
            custom: {
                loyaltyPointsBalance: 25,
                loyaltyPointsHistory: JSON.stringify([
                    { orderId: 'older', earnedPoints: 5, usedPoints: 0 },
                    { orderId: 'newer', earnedPoints: 20, usedPoints: 0 }
                ])
            }
        }
    };
    const adjustments = [];
    const basket = {
        UUID: 'basket', customerNo: registered ? 'customer' : null, customerEmail: 'shopper@example.test',
        merchandise: 10, promotionDiscount: 0, shipping: 0, tax: 0, wrapping: 0, totalGrossPrice: new Money(10),
        custom: {}, shipments: [{}], defaultShipment: { shippingAddress: {} }, paymentInstruments: [],
        billingAddress: { UUID: 'address', phone: '5555551234', lastModified: new Date(0), setPhone(phone) { this.phone = phone; } },
        getAdjustedMerchandizeTotalNetPrice() {
            return new Money(this.merchandise - this.promotionDiscount + (adjustments[0]?.netPrice.value || 0));
        },
        getPriceAdjustmentByPromotionID() { return null; },
        getPriceAdjustments() {
            const iterator = adjustments.values();
            let item = iterator.next();
            return { iterator: () => ({ hasNext: () => !item.done, next() { const value = item.value; item = iterator.next(); return value; } }) };
        },
        createPriceAdjustment(promotionID) {
            const adjustment = {
                promotionID,
                isCustom: () => true,
                setLineItemText() {},
                setPriceValue(value) {
                    this.basePrice = new Money(value);
                    this.netPrice = this.basePrice;
                }
            };
            adjustments.push(adjustment);
            return adjustment;
        },
        removePriceAdjustment(adjustment) { adjustments.splice(adjustments.indexOf(adjustment), 1); },
        removeAllPaymentInstruments() { this.paymentInstruments = []; }
    };
    Object.setPrototypeOf(basket, Basket.prototype);
    const calls = { validatePayment: 0, authorize: 0, failOrder: 0, subscription: 0 };
    const request = { custom: {} };
    const privacy = new Map();
    const req = {
        currentCustomer: { raw: shopper }, session: { privacyCache: privacy }, locale: { id: 'en_US' }, form: {}
    };
    const Transaction = {
        wrap(callback) {
            const before = { ...shopper.profile.custom };
            try {
                return callback();
            } catch (error) {
                shopper.profile.custom = before;
                throw error;
            }
        }
    };
    const mocks = {
        'dw/order/Basket': Basket,
        'dw/value/Money': Money,
        'dw/crypto/MessageDigest': MessageDigest,
        'dw/crypto/Encoding': { toHex: bytes => bytes.toString('hex') },
        'dw/util/Bytes': function Bytes(value, encoding) { return Buffer.from(value, encoding); },
        'dw/system/Transaction': Transaction,
        'dw/system/Site': { getCurrent: () => ({ getCustomPreferenceValue: name => settings[name] }) },
        'dw/web/Resource': { msg: key => key, msgf: key => key },
        'dw/util/StringUtils': { formatMoney: money => (money.available ? '$' + money.value.toFixed(2) : '-') },
        'dw/system/Logger': { error() {} },
        'dw/order/Order': { ORDER_STATUS_CREATED: 'created' },
        'dw/order/OrderMgr': {
            failOrder(order, reopen) {
                assert.equal(reopen, true);
                Object.assign(order.status, { value: 'failed' });
                calls.failOrder += 1;
                return { isError: () => false };
            },
            placeOrder() { return { isError: () => Boolean(calls.rejectPlacement) }; }
        },
        '*/cartridge/scripts/helpers/emailHelpers': load(base, 'scripts/helpers/emailHelpers.js', {})
    };
    const globals = { request, customer: shopper };
    const loyalty = load(cartridge, 'scripts/helpers/loyalty.js', mocks, globals);
    mocks['*/cartridge/scripts/helpers/loyalty'] = loyalty;
    mocks['dw/order/TaxMgr'] = { getTaxationPolicy: () => 'net', TAX_POLICY_GROSS: 'gross' };
    mocks['*/cartridge/scripts/helpers/orderGiftWrapping'] = {
        prepareCalculation() {},
        getAdjustment: () => null,
        applyAdjustment(current) { Object.assign(current, { totalGrossPrice: new Money(current.totalGrossPrice.value + current.wrapping) }); }
    };
    const calculation = load(cartridge, 'scripts/helpers/basketCalculationHelpers.js', mocks, globals, {
        calculateTotals(current) {
            calculation.calculateTaxes(current);
            Object.assign(current, { totalGrossPrice: new Money(current.getAdjustedMerchandizeTotalNetPrice().value + current.shipping + current.tax) });
        },
        calculateTaxes() {}
    });
    mocks['*/cartridge/scripts/helpers/basketCalculationHelpers'] = calculation;
    mocks['*/cartridge/scripts/renderTemplateHelper'] = {};
    const Totals = load(cartridge, 'models/totals.js', mocks, globals, function BaseTotals(current) {
        this.grandTotal = mocks['dw/util/StringUtils'].formatMoney(current.totalGrossPrice);
    });
    mocks['*/cartridge/models/totals'] = Totals;

    const baseHelpers = {
        validatePayment() { calls.validatePayment += 1; return { error: !basket.paymentInstruments.length }; },
        handlePayments() { calls.authorize += 1; return { error: false }; },
        validateBillingForm: form => form.errors || {},
        validateFields: form => form.errors || {},
        copyBillingAddressToBasket(address, current) { Object.assign(current.billingAddress, address); },
        recalculateBasket: calculation.calculateTotals,
        calculatePaymentTransaction: () => ({ error: false }),
        sendConfirmationEmail() {},
        placeOrder: order => ({ error: mocks['dw/order/OrderMgr'].placeOrder(order).isError() }),
        createOrder(current) {
            return {
                ...current, status: { value: 'created' }, orderNo: 'new-order', orderToken: 'test-token', custom: {},
                totalGrossPrice: calls.createdOrderTotal || current.totalGrossPrice,
                getCustomerEmail() { return this.customerEmail; },
                setConfirmationStatus() {}, setExportStatus() {}
            };
        }
    };
    const helpers = load(cartridge, 'scripts/checkout/checkoutHelpers.js', mocks, globals, baseHelpers);
    const billingFields = Object.fromEntries([
        'firstName', 'lastName', 'address1', 'address2', 'city', 'postalCode', 'country'
    ].map(name => [name, { value: name }]));
    const billingForm = { addressFields: billingFields, contactInfoFields: { phone: { value: '5555554321' } }, subscribe: {} };
    const routes = {};
    const starts = {};
    const finishes = {};
    const server = {
        middleware: { https: Symbol('https') },
        extend() {}, get() {}, exports: () => routes,
        prepend(name, ...steps) { starts[name] = steps.at(-1); },
        append(name, step) { finishes[name] = step; },
        forms: { getForm: () => billingForm },
        post(name, ...steps) { routes[name] = steps; }
    };
    const csrf = Symbol('csrf');
    Object.assign(mocks, {
        server,
        'dw/order/BasketMgr': { getCurrentBasket: () => basket },
        'dw/util/Locale': { getLocale: () => ({ country: 'US' }) },
        'dw/web/URLUtils': { https: (...values) => values.join('/'), url: name => name },
        '*/cartridge/models/account': function AccountModel() { this.registeredUser = registered; },
        '*/cartridge/models/order': function OrderModel() { this.totals = new Totals(basket); },
        '*/cartridge/scripts/middleware/csrf': { validateAjaxRequest: csrf },
        '*/cartridge/scripts/checkout/checkoutHelpers': helpers,
        '*/cartridge/scripts/helpers/basketValidationHelpers': { validateProducts: () => ({ error: false }) },
        '*/cartridge/scripts/helpers/addressHelpers': {},
        '*/cartridge/scripts/hooks/validateOrder': { validateOrder: () => ({ error: false }) },
        '*/cartridge/scripts/hooks/postAuthorizationHandling': { postAuthorization() {} },
        '*/cartridge/scripts/hooks/fraudDetection': { fraudDetection: () => ({ status: 'success' }) },
        '*/cartridge/scripts/helpers/hooks': (hook, method, ...args) => {
            if (hook === 'app.customer.subscription') calls.subscription += 1;
            return args.pop()(...args);
        }
    });
    load(base, 'controllers/CheckoutServices.js', mocks, globals);
    load(cartridge, 'controllers/CheckoutServices.js', mocks, globals);
    const submit = routes.SubmitNoPayment;
    assert.equal(submit[0], server.middleware.https);
    assert.equal(submit[1], csrf);

    return {
        calls, basket, shopper, helpers, billingForm, request,
        totals: () => new Totals(basket),
        recalculate: () => calculation.calculateTotals(basket),
        apply: points => loyalty.updateRedemption(basket, shopper, 'apply', String(points)),
        applyAtCheckout(points) {
            let result;
            req.form = { action: 'apply', points: String(points) };
            routes.UpdateLoyaltyRedemption.at(-1)(req, { setStatusCode() {}, json(value) { result = value; } }, () => {});
            return result;
        },
        remove: () => loyalty.updateRedemption(basket, shopper, 'remove'),
        state: () => loyalty.getCheckoutState(basket, shopper),
        submit() {
            let result;
            submit[2](req, { json(value) { result = value; } }, () => {});
            return result;
        },
        placeOrder() {
            request.custom = {};
            const result = {};
            const assign = data => Object.assign(result, data);
            const res = { json: assign, setViewData: assign, getViewData: () => result };
            const done = () => finishes.PlaceOrder(req, res, () => {});
            starts.PlaceOrder(req, res, () => routes.PlaceOrder.at(-1)(req, res, done));
            return result;
        },
        validate(changeAfterSnapshot = () => {}, changeAfterCalculation = () => {}) {
            request.custom = {};
            helpers.captureRedemption(basket);
            changeAfterSnapshot();
            calculation.calculateTotals(basket);
            changeAfterCalculation();
            return helpers.validatePayment(req, basket);
        }
    };
}

test('full loyalty coverage confirms billing, skips authorization, and spends FIFO once', () => {
    const checkout = makeCheckout();
    const { helpers, calls, basket, shopper } = checkout;
    assert.equal(checkout.apply(10), null);
    assert.equal(checkout.totals().noPaymentRequired, true);
    assert.equal(checkout.submit().error, false);
    assert.equal(basket.billingAddress.phone, '5555554321');
    assert.equal(checkout.validate().error, false);
    const order = helpers.createOrder(basket);
    assert.equal(order.paymentInstruments.length, 0);
    assert.equal(helpers.handlePayments(order, order.orderNo).error, false);
    assert.equal(calls.validatePayment, 0);
    assert.equal(calls.authorize, 0);
    assert.equal(helpers.placeOrder(order, {}).error, false);
    assert.equal(shopper.profile.custom.loyaltyPointsBalance, 15);
    assert.equal(order.custom.loyaltyPointsEarned, 0);
    assert.deepEqual(JSON.parse(shopper.profile.custom.loyaltyPointsHistory).map(entry => entry.usedPoints), [5, 5, 0]);
});

test('the native PlaceOrder route returns confirmation for a fully redeemed basket', () => {
    const checkout = makeCheckout();
    checkout.apply(10);
    const missingBilling = checkout.placeOrder();
    assert.equal(missingBilling.error, true);
    assert.equal(missingBilling.errorStage.step, 'billingAddress');
    assert.equal(missingBilling.errorMessage, 'error.loyalty.billing.required');
    assert.equal(missingBilling.redirectUrl, undefined);

    assert.equal(checkout.submit().error, false);
    checkout.basket.billingAddress.lastModified = new Date(1);
    const order = checkout.placeOrder();
    assert.equal(order.error, false);
    assert.equal(order.orderID, 'new-order');
    assert.equal(order.continueUrl, 'Order-Confirm');
    assert.equal(checkout.calls.authorize, 0);
});

test('zero-order validation removes a stale basket instrument and keeps the saved wallet', () => {
    const checkout = makeCheckout();
    checkout.apply(10);
    assert.equal(checkout.submit().error, false);
    const result = checkout.validate(undefined, () => { checkout.basket.paymentInstruments.push('stale-card'); });
    assert.equal(result.error, false);
    assert.equal(checkout.basket.paymentInstruments.length, 0);
    assert.deepEqual(checkout.shopper.wallet, ['saved-card']);
});

test('partial redemption and shipping, tax, or gift wrapping leave normal payment due', () => {
    [[5, null], [10, 'shipping'], [10, 'tax'], [10, 'wrapping']].forEach(([points, charge]) => {
        const checkout = makeCheckout();
        if (charge) checkout.basket[charge] = 1;
        checkout.basket.paymentInstruments = ['selected-card'];
        assert.equal(checkout.apply(points), null);
        assert.equal(checkout.basket.totalGrossPrice.value, charge ? 1 : 5);
        assert.equal(checkout.totals().noPaymentRequired, false);
        assert.equal(checkout.submit().redirectUrl, 'Checkout-Begin/stage/payment');
        assert.equal(checkout.validate().error, false);
        assert.deepEqual(checkout.basket.paymentInstruments, ['selected-card']);
        assert.equal(checkout.calls.validatePayment, 1);
        const order = checkout.helpers.createOrder(checkout.basket);
        assert.equal(checkout.helpers.handlePayments(order, order.orderNo).error, false);
        assert.equal(checkout.calls.authorize, 1);
    });
});

test('apply and remove can repeat, clearing a selected basket card and retaining the wallet', () => {
    const checkout = makeCheckout();
    for (let iteration = 0; iteration < 2; iteration += 1) {
        checkout.basket.paymentInstruments = ['selected-card'];
        assert.equal(checkout.apply(10), null);
        assert.equal(checkout.totals().noPaymentRequired, true);
        assert.equal(checkout.basket.paymentInstruments.length, 0);
        assert.deepEqual(checkout.shopper.wallet, ['saved-card']);
        assert.equal(checkout.remove(), null);
        assert.equal(checkout.totals().noPaymentRequired, false);
        assert.equal(checkout.basket.totalGrossPrice.value, 10);
        assert.equal(checkout.basket.paymentInstruments.length, 0);
    }
});

test('applying 20 points to a $20 basket and replacing them with 10 updates the payable amount', () => {
    const checkout = makeCheckout();
    checkout.basket.merchandise = 20;
    checkout.recalculate();
    assert.equal(checkout.apply(20), null);
    assert.equal(checkout.basket.totalGrossPrice.value, 0);
    assert.equal(checkout.totals().noPaymentRequired, true);

    assert.equal(checkout.apply(10), null);
    assert.equal(checkout.basket.totalGrossPrice.value, 10);
    assert.equal(checkout.state().selectedPoints, 10);
    assert.equal(checkout.totals().noPaymentRequired, false);
});

test('the checkout update response changes from $5 payable to no payment when 5 points are replaced with 10', () => {
    const checkout = makeCheckout();
    const partial = checkout.applyAtCheckout(5);
    assert.equal(partial.error, false);
    assert.equal(partial.totals.grandTotal, '$5.00');
    assert.equal(partial.totals.noPaymentRequired, false);
    assert.equal(partial.totals.loyalty.selectedPoints, 5);

    const full = checkout.applyAtCheckout(10);
    assert.equal(full.error, false);
    assert.equal(full.totals.grandTotal, '$0.00');
    assert.equal(full.totals.noPaymentRequired, true);
    assert.equal(full.totals.loyalty.selectedPoints, 10);
    assert.equal(Object.hasOwn(full.totals.loyalty, 'noPaymentRequired'), false);
});

test('PlaceOrder catches a newly positive gross total and a changed redemption snapshot', () => {
    const checkout = makeCheckout();
    checkout.apply(10);
    assert.equal(checkout.submit().error, false);
    assert.equal(checkout.validate(() => { checkout.basket.shipping = 2; }).error, true);
    assert.equal(checkout.request.custom.checkoutPaymentRefresh, true);
    assert.equal(checkout.helpers.createOrder(checkout.basket), null);

    assert.equal(checkout.validate(() => checkout.remove()).error, true);
    assert.equal(checkout.request.custom.loyaltyRedemptionError, true);

    // A change in another tab can precede captureRedemption in this request.
    assert.equal(checkout.validate().error, true);
    assert.equal(checkout.request.custom.checkoutPaymentRefresh, true);
});

test('zero checkout requires native billing and phone validation, checkout email, and billing confirmation', () => {
    const checkout = makeCheckout();
    checkout.apply(10);
    assert.equal(checkout.validate().error, true);
    checkout.billingForm.addressFields.errors = { firstName: 'required' };
    checkout.billingForm.contactInfoFields.errors = { phone: 'required' };
    const failed = checkout.submit();
    assert.equal(failed.fieldErrors[0].firstName, 'required');
    assert.equal(failed.fieldErrors[1].phone, 'required');
    delete checkout.billingForm.addressFields.errors;
    delete checkout.billingForm.contactInfoFields.errors;
    checkout.basket.customerEmail = '';
    assert.equal(checkout.submit().redirectUrl, 'Checkout-Begin');
    checkout.basket.customerEmail = 'shopper@example.test';
    assert.equal(checkout.submit().error, false);
    checkout.basket.billingAddress.setPhone('5555556789');
    assert.equal(checkout.validate().error, true);
    assert.equal(checkout.request.custom.noPaymentBillingRequired, true);
});

test('failed placement rolls back loyalty and fails the order so the basket can reopen', () => {
    const checkout = makeCheckout();
    checkout.apply(10);
    checkout.submit();
    assert.equal(checkout.validate().error, false);
    const before = { ...checkout.shopper.profile.custom };
    checkout.calls.rejectPlacement = true;
    const order = checkout.helpers.createOrder(checkout.basket);
    assert.equal(checkout.helpers.placeOrder(order, {}).error, true);
    assert.equal(order.status.value, 'failed');
    assert.equal(checkout.calls.failOrder, 1);
    assert.deepEqual(checkout.shopper.profile.custom, before);

    checkout.calls.rejectPlacement = false;
    assert.equal(checkout.validate().error, false);
    const retry = checkout.helpers.createOrder(checkout.basket);
    assert.equal(checkout.helpers.placeOrder(retry, {}).error, false);
    assert.equal(checkout.shopper.profile.custom.loyaltyPointsBalance, 15);
});

test('a paid checkout without redemption still authorizes payment and an unavailable total cannot bypass it', () => {
    const checkout = makeCheckout();
    checkout.basket.paymentInstruments = ['selected-card'];
    assert.equal(checkout.validate().error, false);
    const order = checkout.helpers.createOrder(checkout.basket);
    assert.equal(checkout.helpers.handlePayments(order, order.orderNo).error, false);
    assert.equal(checkout.calls.authorize, 1);
    checkout.basket.totalGrossPrice = new Money(null);
    assert.equal(checkout.totals().noPaymentRequired, false);
});

test('guest free products and promotions with loyalty disabled can be ordered without payment', () => {
    [{ registered: false }, { loyaltyEnabled: false }].forEach(options => {
        const checkout = makeCheckout(options);
        if (options.registered === false) {
            checkout.basket.merchandise = 0;
        } else {
            checkout.basket.promotionDiscount = 10;
        }
        const balance = checkout.shopper.profile.custom.loyaltyPointsBalance;
        checkout.basket.paymentInstruments = ['previous-card'];
        checkout.recalculate();
        assert.equal(checkout.totals().loyalty, null);
        assert.equal(checkout.totals().noPaymentRequired, true);
        assert.equal(checkout.basket.paymentInstruments.length, 0);
        assert.equal(checkout.placeOrder().error, true);
        assert.equal(checkout.submit().error, false);
        assert.equal(checkout.placeOrder().continueUrl, 'Order-Confirm');
        assert.equal(checkout.calls.authorize, 0);
        assert.equal(checkout.shopper.profile.custom.loyaltyPointsBalance, balance);
    });
});

test('a free product with paid shipping still requires payment', () => {
    const checkout = makeCheckout({ registered: false });
    checkout.basket.merchandise = 0;
    checkout.basket.shipping = 5;
    checkout.recalculate();
    assert.equal(checkout.totals().grandTotal, '$5.00');
    assert.equal(checkout.totals().noPaymentRequired, false);
    assert.equal(checkout.submit().redirectUrl, 'Checkout-Begin/stage/payment');
    assert.equal(checkout.placeOrder().error, true);
    assert.equal(checkout.calls.validatePayment, 1);
});

test('billing asks for a review if a promotion makes the selected redemption invalid', () => {
    const checkout = makeCheckout();
    assert.equal(checkout.apply(10), null);
    checkout.basket.promotionDiscount = 10;
    assert.equal(checkout.submit().redirectUrl, 'Checkout-Begin/stage/payment');
    assert.equal(checkout.totals().loyalty.selectedPoints, 0);
    assert.equal(checkout.totals().noPaymentRequired, true);
    assert.equal(checkout.submit().error, false);
});

test('a newly created order whose total changed from $0 is failed before authorization', () => {
    const checkout = makeCheckout({ registered: false });
    checkout.basket.merchandise = 0;
    assert.equal(checkout.submit().error, false);
    checkout.calls.createdOrderTotal = new Money(1);
    assert.equal(checkout.placeOrder().error, true);
    assert.equal(checkout.calls.failOrder, 1);
    assert.equal(checkout.calls.authorize, 0);
});

test('a zero total cannot bypass payment if the loyalty balance changes before placement', () => {
    const checkout = makeCheckout();
    checkout.apply(10);
    assert.equal(checkout.submit().error, false);

    assert.equal(checkout.validate(() => {
        checkout.shopper.profile.custom.loyaltyPointsBalance = 0;
        checkout.shopper.profile.custom.loyaltyPointsHistory = '[]';
    }).error, true);
    assert.equal(checkout.request.custom.loyaltyRedemptionError, true);
    assert.equal(checkout.totals().noPaymentRequired, false);
    assert.equal(checkout.calls.authorize, 0);
});
