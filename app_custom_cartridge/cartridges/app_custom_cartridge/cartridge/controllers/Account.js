'use strict';

/**
 * @namespace Account
 */

var server = require('server');
var csrfProtection = require('*/cartridge/scripts/middleware/csrf');
// SFCC resolves superModule dynamically; TypeScript cannot resolve its virtual module ID.
// @ts-ignore
server.extend(module.superModule);

/**
 * Replaces base SubmitRegistration: validates custom fields, creates the customer,
 * persists custom attributes and merges recently viewed products.
 */
server.replace(
    'SubmitRegistration',
    server.middleware.https,
    csrfProtection.validateAjaxRequest,
    function (req, res, next) {
        var CustomerMgr = require('dw/customer/CustomerMgr');
        var Resource = require('dw/web/Resource');
        var formErrors = require('*/cartridge/scripts/formErrors');
        // @ts-ignore
        var registrationHelper = require('*/cartridge/scripts/helpers/registrationHelper');

        // @ts-ignore
        var registrationForm = server.forms['getForm']('profile'); // eslint-disable-line dot-notation

        // base form validation
        if (registrationForm.customer.email.value.toLowerCase()
            !== registrationForm.customer.emailconfirm.value.toLowerCase()
        ) {
            registrationForm.customer.email.valid = false;
            registrationForm.customer.emailconfirm.valid = false;
            registrationForm.customer.emailconfirm.error = Resource.msg('error.message.mismatch.email', 'forms', null);
            registrationForm.valid = false;
        }

        if (registrationForm.login.password.value
            !== registrationForm.login.passwordconfirm.value
        ) {
            registrationForm.login.password.valid = false;
            registrationForm.login.passwordconfirm.valid = false;
            registrationForm.login.passwordconfirm.error = Resource.msg('error.message.mismatch.password', 'forms', null);
            registrationForm.valid = false;
        }

        if (!CustomerMgr.isAcceptablePassword(registrationForm.login.password.value)) {
            registrationForm.login.password.valid = false;
            registrationForm.login.passwordconfirm.valid = false;
            registrationForm.login.passwordconfirm.error = Resource.msg('error.message.password.constraints.not.matched', 'forms', null);
            registrationForm.valid = false;
        }

        // custom validation (DOB / phone)
        var customValues = registrationHelper.validateRegistrationForm(registrationForm);

        var registrationFormObj = {
            firstName: registrationForm.customer.firstname.value,
            lastName: registrationForm.customer.lastname.value,
            phone: registrationForm.customer.phone.value,
            email: registrationForm.customer.email.value,
            emailConfirm: registrationForm.customer.emailconfirm.value,
            password: registrationForm.login.password.value,
            passwordConfirm: registrationForm.login.passwordconfirm.value,
            validForm: registrationForm.valid,
            form: registrationForm,
            customDob: customValues.customDob,
            customPhone: customValues.customPhone
        };

        if (registrationForm.valid) {
            res.setViewData(registrationFormObj);

            this.on('route:BeforeComplete', function (innerReq, innerRes) {
                var Transaction = require('dw/system/Transaction');
                var accountHelpers = require('*/cartridge/scripts/helpers/accountHelpers');
                // @ts-ignore
                var recentlyViewedHelper = require('*/cartridge/scripts/helpers/recentlyViewedHelper');
                var authenticatedCustomer;
                var serverError;

                var formData = innerRes.getViewData();

                if (formData.validForm) {
                    var login = formData.email;
                    var password = formData.password;

                    try {
                        var existingProfile = CustomerMgr.searchProfile('email = {0}', login);
                        var extProfile = existingProfile
                            && existingProfile.customer.externalProfiles.length
                            && !existingProfile.credentials.passwordSet
                            ? existingProfile.customer.externalProfiles[0]
                            : null;

                        if (extProfile) {
                            // Google se pehle registered account: external login + registration form ka password/login set
                            var externalID = extProfile.externalID;
                            var provider = extProfile.authenticationProviderID;

                            Transaction.wrap(function () {
                                authenticatedCustomer = CustomerMgr.loginExternallyAuthenticatedCustomer(provider, externalID, false);

                                if (!authenticatedCustomer) {
                                    throw { authError: true };
                                }

                                var profile = authenticatedCustomer.getProfile();
                                var credentials = profile.credentials;

                                // 1. password set (old password verify nahi hoga)
                                var pwdStatus = credentials.setPassword(password, password, false);
                                if (pwdStatus.error) {
                                    throw { authError: true, status: pwdStatus.code };
                                }

                                // 2. same password se login set
                                if (credentials.login !== login) {
                                    var loginSet = credentials.setLogin(login, password);

                                    if (!loginSet) {
                                        throw { authError: true };
                                    }
                                }

                                profile.firstName = formData.firstName;
                                profile.lastName = formData.lastName;
                                profile.phoneHome = formData.phone;
                                profile.email = login;
                            });
                        } else {
                            // normal new customer flow
                            Transaction.wrap(function () {
                                var error = {};
                                var newCustomer = CustomerMgr.createCustomer(login, password);

                                var authenticateCustomerResult = CustomerMgr.authenticateCustomer(login, password);
                                if (authenticateCustomerResult.status !== 'AUTH_OK') {
                                    error = { authError: true, status: authenticateCustomerResult.status };
                                    throw error;
                                }

                                authenticatedCustomer = CustomerMgr.loginCustomer(authenticateCustomerResult, false);

                                if (!authenticatedCustomer) {
                                    error = { authError: true, status: authenticateCustomerResult.status };
                                    throw error;
                                } else {
                                    var newCustomerProfile = newCustomer.getProfile();

                                    newCustomerProfile.firstName = formData.firstName;
                                    newCustomerProfile.lastName = formData.lastName;
                                    newCustomerProfile.phoneHome = formData.phone;
                                    newCustomerProfile.email = formData.email;
                                }
                            });
                        }
                    } catch (e) {
                        if (e.authError) {
                            serverError = true;
                        } else {
                            formData.validForm = false;
                            formData.form.customer.email.valid = false;
                            formData.form.customer.emailconfirm.valid = false;
                            formData.form.customer.email.error = Resource.msg('error.message.username.invalid', 'forms', null);
                        }
                    }
                }

                delete formData.password;
                delete formData.passwordConfirm;
                formErrors.removeFormValues(formData.form);

                if (serverError) {
                    innerRes.setStatusCode(500);
                    innerRes.json({
                        success: false,
                        errorMessage: Resource.msg('error.message.unable.to.create.account', 'login', null)
                    });

                    return;
                }

                if (formData.validForm) {
                    // custom attributes + recently viewed merge
                    registrationHelper.saveProfileAttributes(
                        authenticatedCustomer,
                        formData.customDob,
                        formData.customPhone
                    );
                    recentlyViewedHelper.mergeOnLogin(authenticatedCustomer);

                    // send a registration email
                    accountHelpers.sendCreateAccountEmail(authenticatedCustomer.profile);

                    innerRes.setViewData({ authenticatedCustomer: authenticatedCustomer });
                    innerRes.json({
                        success: true,
                        redirectUrl: accountHelpers.getLoginRedirectURL(innerReq.querystring.rurl, innerReq.session.privacyCache, true)
                    });

                    innerReq.session.privacyCache.set('args', null);
                } else {
                    innerRes.json({
                        fields: formErrors.getFormErrors(formData)
                    });
                }
            });
        } else {
            res.json({
                fields: formErrors.getFormErrors(registrationForm)
            });
        }

        return next();
    }
);

/**
 * Adds the formatted Date-type DOB to the account dashboard model.
 */
server.append('Show', function (req, res, next) {
    // @ts-ignore
    var registrationHelper = require('*/cartridge/scripts/helpers/registrationHelper');
    var viewData = res.getViewData();
    var profile = req.currentCustomer.raw && req.currentCustomer.raw.profile;

    if (profile && viewData && viewData.account && viewData.account.profile && profile.custom.dateOfBirth) {
        viewData.account.profile.dateOfBirth = registrationHelper.formatDate(profile.custom.dateOfBirth);
    }

    return next();
});

server.append('Login', function (req, res, next) {
    // @ts-ignore
    var recentlyViewedHelper = require('*/cartridge/scripts/helpers/recentlyViewedHelper');
    recentlyViewedHelper.mergeOnLogin(res.getViewData().authenticatedCustomer);
    return next();
});

module.exports = server.exports();