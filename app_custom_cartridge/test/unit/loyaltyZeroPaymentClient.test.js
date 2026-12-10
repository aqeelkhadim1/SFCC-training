'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const client = fs.readFileSync(require.resolve('../../cartridges/app_custom_cartridge/cartridge/client/default/js/loyalty'), 'utf8');
const nativeClient = fs.readFileSync(require.resolve('../../../storefront-reference-architecture-master/cartridges/app_storefront_base/cartridge/client/default/js/checkout/checkout'), 'utf8');

function element(attributes = {}, children = {}) {
    const attrs = { ...attributes };
    const data = {};
    const elements = { ...children };
    return {
        length: 1,
        disabled: false,
        handlers: {},
        attr(name, value) {
            if (value === undefined) return attrs[name];
            attrs[name] = value;
            return this;
        },
        data(name, value) {
            if (value === undefined) return data[name] ?? attrs[`data-${name}`];
            data[name] = value;
            return this;
        },
        find(selector) {
            elements[selector] ||= element();
            return elements[selector];
        },
        prop(name, value) {
            if (value === undefined) return this[name];
            this[name] = value;
            return this;
        },
        on(event, selector, listener) { this.handlers[event] = listener || selector; },
        trigger(event) { this.triggered = event; },
        stop() { this.stopped = true; },
        hide() { this.hidden = true; },
        empty() { this.cleared = true; },
        addClass() { return this; },
        val() { return '10'; },
        serialize() { return ''; },
        text() { return this; },
        toggleClass() { return this; }
    };
}

test('apply, replace and remove loyalty points switch the saved-card controls on the checkout page', () => {
    let paymentMethod = element({ 'data-payment-method-id': '', 'data-paid-payment-method-id': 'CREDIT_CARD', 'data-is-new-payment': false });
    let paymentControls = element();
    const billingForm = element({
        action: 'CheckoutServices-SubmitNoPayment', 'data-paid-payment-url': 'CheckoutServices-SubmitPayment',
        'data-no-payment-required': 'true', 'data-no-payment-url': 'CheckoutServices-SubmitNoPayment'
    }, {
        '.payment-information': paymentMethod,
        '[data-checkout-payment-controls]': paymentControls
    });
    const points = element();
    let enteredPoints = '10';
    points.val = () => enteredPoints;
    const section = element({
        'data-available-points': '25', 'data-selected-points': '10'
    }, { '[data-loyalty-points]': points });
    const body = element();
    const paymentDetails = element();
    const submitPayment = element();
    const placeOrder = element();
    let callbacks;
    let request;
    placeOrder.add = () => ({
        map(callback) { return { get: () => [placeOrder, submitPayment].map(button => callback.call(button)) }; },
        prop(name, value) {
            [placeOrder, submitPayment].forEach((button, index) => button.prop(name, typeof value === 'function' ? value(index) : value));
        }
    });
    const page = element();
    const checkout = element({ 'data-checkout-stage': 'payment' });
    const selectors = {
        '[data-checkout-loyalty]': section, 'body': body, '.payment-details': paymentDetails,
        '.submit-payment': submitPayment, '.place-order': placeOrder, '#dwfrm_billing': billingForm,
        '#checkout-main': checkout, 'html, body': page
    };
    const document = element();
    const $ = selector => {
        if (typeof selector === 'function') return selector();
        if (selector === document || typeof selector === 'object') return selector;
        assert.ok(selectors[selector], `Unexpected selector: ${selector}`);
        return selectors[selector];
    };
    $.ajax = settings => {
        request = settings;
        callbacks = {};
        const ajax = {};
        ['done', 'fail', 'always'].forEach(name => { ajax[name] = callback => { callbacks[name] = callback; return ajax; }; });
        return ajax;
    };
    vm.runInNewContext(client, { $, document, require: () => ({
        updateTotals(totals) { assert.equal(paymentControls.hidden, totals.noPaymentRequired); }
    }) });

    assert.equal(billingForm.attr('action'), 'CheckoutServices-SubmitNoPayment');
    assert.equal(paymentMethod.data('payment-method-id'), '');
    assert.equal(paymentControls.disabled, true);
    assert.equal(paymentControls.hidden, true);
    assert.equal(paymentDetails.cleared, true);
    assert.equal(paymentDetails.hidden, true);

    section.handlers.click.call(element({ 'data-loyalty-action': 'remove' }));
    assert.equal(submitPayment.disabled, true);
    assert.equal(placeOrder.disabled, true);
    const paidState = { availablePoints: 25, selectedPoints: 0 };
    const totals = (loyalty, noPaymentRequired = false) => ({ loyalty, noPaymentRequired });
    callbacks.done({ error: false, totals: totals(paidState) });
    callbacks.always();
    assert.equal(billingForm.attr('action'), 'CheckoutServices-SubmitPayment');
    assert.equal(paymentMethod.data('payment-method-id'), 'CREDIT_CARD');
    assert.equal(paymentMethod.attr('data-payment-method-id'), 'CREDIT_CARD');
    assert.equal(paymentMethod.data('is-new-payment'), false);
    assert.equal(paymentControls.hidden, false);
    assert.equal(paymentControls.disabled, false);
    assert.equal(paymentDetails.hidden, false);
    assert.equal(submitPayment.disabled, false);
    assert.equal(placeOrder.disabled, false);

    const coveredState = { ...paidState, selectedPoints: 10 };
    const partialState = { ...paidState, selectedPoints: 5 };
    const apply = element({ 'data-loyalty-action': 'apply' });
    enteredPoints = '5';
    section.handlers.click.call(apply);
    assert.equal(request.data.points, '5');
    callbacks.done({ error: false, totals: totals(partialState) });
    callbacks.always();

    paymentMethod = element({ 'data-payment-method-id': 'CREDIT_CARD', 'data-paid-payment-method-id': 'CREDIT_CARD' });
    paymentControls = element();
    selectors['#dwfrm_billing'] = element({ action: 'CheckoutServices-SubmitPayment', 'data-paid-payment-url': 'CheckoutServices-SubmitPayment' }, {
        '.payment-information': paymentMethod,
        '[data-checkout-payment-controls]': paymentControls
    });
    enteredPoints = '10';
    section.handlers.click.call(apply);
    assert.equal(request.data.points, '10');
    callbacks.done({ error: false, totals: totals(coveredState, true) });
    body.handlers['checkout:updateCheckoutView']({}, { order: { totals: totals(paidState) } });
    callbacks.always();
    assert.equal(selectors['#dwfrm_billing'].attr('action'), 'CheckoutServices-SubmitNoPayment');
    assert.equal(paymentMethod.data('payment-method-id'), '');
    assert.equal(paymentMethod.attr('data-payment-method-id'), '');
    assert.equal(paymentControls.disabled, true);
    assert.equal(paymentControls.hidden, true);

    section.handlers.click.call(apply);
    callbacks.done({ error: false, totals: totals(partialState) });
    callbacks.always();
    assert.equal(selectors['#dwfrm_billing'].attr('action'), 'CheckoutServices-SubmitPayment');
    assert.equal(paymentControls.disabled, false);
    assert.equal(paymentControls.hidden, false);

    body.handlers['checkout:updateCheckoutView']({}, { order: { totals: totals(coveredState, true) } });

    const noPaymentRequest = { url: 'CheckoutServices-SubmitNoPayment' };
    document.handlers.ajaxSuccess({}, {}, noPaymentRequest, { error: true });
    assert.equal(placeOrder.triggered, undefined);
    checkout.attr('data-checkout-stage', 'placeOrder');
    document.handlers.ajaxSuccess({}, {}, { url: 'CheckoutServices-SubmitPayment' }, { error: false });
    assert.equal(placeOrder.triggered, undefined);
    document.handlers.ajaxSuccess({}, {}, noPaymentRequest, { error: false });
    assert.equal(page.stopped, true);
    assert.equal(placeOrder.triggered, 'focus');

    const confirmationInputs = {
        'input[name="orderID"]': element({ value: 'test-order' }),
        'input[name="orderToken"]': element({ value: 'test-token' })
    };
    const orderId = confirmationInputs['input[name="orderID"]'];
    const orderToken = confirmationInputs['input[name="orderToken"]'];
    orderId.add = other => ({ attr(name, value) { orderId.attr(name, value); other.attr(name, value); } });
    const confirmationForm = { children: selector => confirmationInputs[selector] };
    document.handlers.submit.call(confirmationForm);
    assert.equal(orderId.attr('type'), 'hidden');
    assert.equal(orderToken.attr('type'), 'hidden');
    assert.equal(orderId.attr('value'), 'test-order');
    assert.equal(orderToken.attr('value'), 'test-token');
});

test('checkout switches payment fields using the gross total when the loyalty panel is absent', () => {
    const section = Object.assign(element(), { length: 0 });
    const controls = element();
    const paymentMethod = element({ 'data-payment-method-id': '', 'data-paid-payment-method-id': 'CREDIT_CARD' });
    const billingForm = element({
        action: 'CheckoutServices-SubmitNoPayment', 'data-paid-payment-url': 'CheckoutServices-SubmitPayment',
        'data-no-payment-required': 'true', 'data-no-payment-url': 'CheckoutServices-SubmitNoPayment'
    }, { '[data-checkout-payment-controls]': controls, '.payment-information': paymentMethod });
    const body = element();
    const placeOrder = Object.assign(element(), { add: () => ({}) });
    const document = element();
    const selectors = {
        '[data-checkout-loyalty]': section, '#dwfrm_billing': billingForm, body, '.place-order': placeOrder,
        '.submit-payment': element(), '.payment-details': element(), '#checkout-main': element({ 'data-checkout-stage': 'payment' })
    };
    const $ = value => (typeof value === 'function' ? value() : selectors[value] || document);
    vm.runInNewContext(client, { $, document, require: () => ({}) });

    assert.equal(controls.hidden, true);
    assert.equal(controls.disabled, true);
    assert.equal(billingForm.attr('action'), 'CheckoutServices-SubmitNoPayment');

    body.handlers['checkout:updateCheckoutView']({}, { order: { totals: { loyalty: null } } });
    assert.equal(controls.hidden, true);
    assert.equal(controls.disabled, true);
    assert.equal(billingForm.attr('action'), 'CheckoutServices-SubmitNoPayment');

    body.handlers['checkout:updateCheckoutView']({}, { order: { totals: { noPaymentRequired: false, loyalty: null } } });
    assert.equal(controls.hidden, false);
    assert.equal(paymentMethod.data('payment-method-id'), 'CREDIT_CARD');
    assert.equal(billingForm.attr('action'), 'CheckoutServices-SubmitPayment');

    body.handlers['checkout:updateCheckoutView']({}, { order: { totals: { noPaymentRequired: true, loyalty: null } } });
    assert.equal(controls.hidden, true);
    assert.equal(controls.disabled, true);
    assert.equal(billingForm.attr('action'), 'CheckoutServices-SubmitNoPayment');
});

test('native checkout sends billing and PlaceOrder requests with a blank saved-card CVV in zero mode', () => {
    const checkout = element({ 'data-checkout-stage': 'payment', 'data-customer-type': 'registered' });
    const form = element({ action: 'CheckoutServices-SubmitPayment' });
    const payment = element({ 'data-payment-method-id': 'CREDIT_CARD', 'data-is-new-payment': false });
    const savedCardCvv = element();
    savedCardCvv.val = () => '';
    const placeOrder = element({ 'data-action': 'CheckoutServices-PlaceOrder' });
    const selectors = {
        '#checkout-main': checkout,
        '.data-checkout-stage': checkout,
        '#dwfrm_billing': form,
        '.payment-information': payment,
        '.saved-payment-instrument.selected-payment .saved-payment-security-code': savedCardCvv,
        '.place-order': placeOrder
    };
    const $ = selector => (typeof selector === 'string' ? selectors[selector] || element() : selector);
    $.fn = {};
    $.Deferred = () => {
        let success;
        return {
            done(callback) { success = callback; },
            fail() {},
            reject() {},
            resolve() { success(); }
        };
    };
    const requests = [];
    $.ajax = settings => requests.push(settings);
    const window = Object.assign(element(), { location: { pathname: '/checkout' }, history: { pushState() {} } });
    const module = { exports: {} };
    vm.runInNewContext(nativeClient, {
        $, jQuery: $, module, window, document: { title: 'Checkout' },
        require: name => (name.endsWith('scrollAnimate') ? () => {} : { clearPreviousErrors() {} })
    });
    $.fn.checkout.call(checkout);

    checkout.handlers.click();
    assert.equal(requests.length, 0);

    // These values are present in the zero-payment markup before the loyalty bundle runs.
    payment.attr('data-payment-method-id', '');
    form.attr('action', 'CheckoutServices-SubmitNoPayment');
    checkout.handlers.click();
    assert.equal(requests[0].url, 'CheckoutServices-SubmitNoPayment');
    assert.equal(requests[0].data.includes('securityCode'), false);

    requests[0].success({ customer: { registeredUser: true, customerPaymentInstruments: [] }, order: {}, error: false });
    assert.equal(checkout.attr('data-checkout-stage'), 'placeOrder');
    checkout.handlers.click();
    assert.equal(requests[1].url, 'CheckoutServices-PlaceOrder');
});
