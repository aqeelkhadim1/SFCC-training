'use strict';

var assert = require('assert');
var fs = require('fs');
var vm = require('vm');

var clientPath = require.resolve('../../cartridges/app_custom_cartridge/cartridge/client/default/js/loyalty');

function element(initialAttributes) {
    var attributes = initialAttributes || {};
    var children = {};
    return {
        length: 1,
        handlers: {},
        disabled: false,
        attr: function (name, value) {
            if (arguments.length === 1) {
                return attributes[name];
            }
            attributes[name] = value;
            return this;
        },
        find: function (selector) {
            children[selector] = children[selector] || element();
            return children[selector];
        },
        prop: function (name, value) {
            if (arguments.length === 1) {
                return this[name];
            }
            this[name] = value;
            return this;
        },
        text: function (value) {
            this.textValue = value;
            return this;
        },
        val: function (value) {
            if (arguments.length === 0) {
                return this.value;
            }
            this.value = value;
            return this;
        },
        toggleClass: function (name, enabled) {
            this[name] = enabled;
            return this;
        },
        on: function (events, selector, handler) {
            var handlers = this.handlers;
            events.split(' ').forEach(function (event) {
                handlers[event] = handler || selector;
            });
        }
    };
}

describe('Checkout loyalty client', function () {
    var section;
    var body;
    var placeOrder;
    var discount;
    var documentEvents;
    var calls;
    var refreshedTotals;

    function click(action) {
        var button = section.find('[data-loyalty-action="' + action + '"]');
        button.attr('data-loyalty-action', action);
        section.handlers.click.call(button);
    }

    function state(points, balance, discountAmount) {
        return {
            availablePoints: balance,
            selectedPoints: points,
            rateLabel: '10 points = $1.00 discount',
            minimumLabel: 'Minimum redemption: 10 points',
            discountFormatted: discountAmount
        };
    }

    beforeEach(function () {
        section = element({
            'data-available-points': '150',
            'data-selected-points': '0',
            'data-update-url': '/CheckoutServices-UpdateLoyaltyRedemption',
            'data-applied-message': 'Applied.',
            'data-removed-message': 'Removed.',
            'data-changed-message': 'Redemption changed.',
            'data-error-message': 'Try again.'
        });
        section.find('[data-loyalty-csrf]').attr('name', 'csrf_token').val('token-1');
        body = element();
        documentEvents = element();
        placeOrder = element();
        placeOrder.is = function (selector) { return selector === '.place-order'; };
        discount = element();
        calls = [];
        refreshedTotals = [];

        var elements = {
            '[data-checkout-loyalty]': section,
            '[data-loyalty-discount]': discount,
            '.place-order': placeOrder,
            body: body
        };
        var documentStub = {};
        function jquery(selector) {
            if (typeof selector === 'function') {
                selector();
                return undefined;
            }
            if (selector === documentStub) {
                return documentEvents;
            }
            return elements[selector] || selector;
        }
        jquery.ajax = function (options) {
            var call = { options: options };
            calls.push(call);
            return {
                done: function (handler) { call.done = handler; return this; },
                fail: function (handler) { call.fail = handler; return this; },
                always: function (handler) { call.always = handler; return this; }
            };
        };

        vm.runInNewContext(fs.readFileSync(clientPath, 'utf8'), {
            $: jquery,
            document: documentStub,
            require: function (name) {
                assert.strictEqual(name, 'base/checkout/summary');
                return { updateTotals: function (totals) { refreshedTotals.push(totals); } };
            }
        }, { filename: clientPath });
    });

    it('posts CSRF and points, prevents repeated submissions, and refreshes native totals on apply and remove', function () {
        section.find('[data-loyalty-points]').val('50');
        click('apply');
        assert.strictEqual(calls[0].options.data.points, '50');
        assert.strictEqual(calls[0].options.data.csrf_token, 'token-1');
        assert.strictEqual(placeOrder.disabled, true);
        assert.strictEqual(section.find('[data-loyalty-action="apply"]').disabled, true);
        assert.strictEqual(section.find('[data-loyalty-action="remove"]').disabled, true);
        placeOrder.disabled = false;
        documentEvents.handlers['checkout:enableButton']({ type: 'checkout:enableButton' }, placeOrder);
        assert.strictEqual(placeOrder.disabled, true);
        click('apply');
        assert.strictEqual(calls.length, 1);

        var totals = { grandTotal: '$95.00', loyalty: state(50, 150, '-$5.00') };
        calls[0].done({ totals: totals });
        calls[0].always();
        assert.strictEqual(refreshedTotals[0], totals);
        assert.strictEqual(placeOrder.disabled, false);
        assert.strictEqual(section.find('[data-loyalty-available]').textValue, 150);
        assert.strictEqual(section.find('[data-loyalty-selected]').textValue, 50);
        assert.strictEqual(discount.find('[data-loyalty-discount-amount]').textValue, '-$5.00');

        click('remove');
        assert.strictEqual(calls[1].options.data.action, 'remove');
        calls[1].done({ totals: { grandTotal: '$100.00', loyalty: state(0, 150, '') } });
        calls[1].always();
        assert.strictEqual(discount.hidden, true);
        assert.strictEqual(section.find('[data-loyalty-action="remove"]').disabled, true);
        assert.strictEqual(refreshedTotals.length, 2);
    });

    it('shows server validation errors and releases the controls after a rejected request', function () {
        section.find('[data-loyalty-points]').val('200');
        click('apply');
        calls[0].fail({ responseJSON: { errorMessage: 'Insufficient points.' } });
        calls[0].always();
        assert.strictEqual(section.find('[data-loyalty-message]').textValue, 'Insufficient points.');
        assert.strictEqual(placeOrder.disabled, false);
        assert.strictEqual(section.find('[data-loyalty-action="apply"]').disabled, false);
        assert.strictEqual(refreshedTotals.length, 0);
    });

    it('synchronizes cleared redemption and rotates CSRF on native shipping or payment refreshes', function () {
        var refresh = body.handlers['checkout:updateCheckoutView'];
        refresh({}, { order: { totals: { loyalty: state(50, 150, '-$5.00') } } });
        refresh({}, { csrfToken: 'token-2', order: { totals: { loyalty: state(0, 0, '') } } });
        assert.strictEqual(section.find('[data-loyalty-points]').val(), '');
        assert.strictEqual(section.find('[data-loyalty-csrf]').val(), 'token-2');
        assert.strictEqual(section.find('[data-loyalty-action="apply"]').disabled, true);
        assert.strictEqual(section.find('[data-loyalty-message]').textValue, 'Redemption changed.');
        assert.strictEqual(discount.hidden, true);

        refresh({}, { order: { totals: { loyalty: null } } });
        assert.strictEqual(section.hidden, true);
    });
});
