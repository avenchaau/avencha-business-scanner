var supabase = window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY);

let currentRedemptionData = null;
let businessAuthenticated = false;

let businessAccessCode = null;

const SUPPORT_EMAIL = 'support@avencha.com.au';
const FORGOT_CODE = `Forgotten your code or can't find it? Email ${SUPPORT_EMAIL}`;

async function checkBusinessPassword() {
    const password = prompt('Enter business access code:');
    if (!password) return false;

    // Codes are checked on the server; they can't be read from the page.
    const { data, error } = await supabase.rpc('scanner_check_code', { p_code: password.trim() });

    if (!error && data && data.ok) {
        businessAuthenticated = true;
        businessAccessCode = password.trim();
        return true;
    }
    if (data && data.error === 'locked') {
        alert(`Too many incorrect codes on this device. Please wait 15 minutes and try again.\n\n${FORGOT_CODE}`);
    } else if (data && data.error === 'invalid') {
        const left = data.tries_left;
        alert(`Incorrect access code.${left != null ? ` ${left} ${left === 1 ? 'try' : 'tries'} left before this device is paused for 15 minutes.` : ''}\n\n${FORGOT_CODE}`);
    } else {
        alert(`We couldn't check the code. Please try again.\n\n${FORGOT_CODE}`);
    }
    return false;
}

const formatDate = (value) => value
    ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
    : null;

async function loadRedemptionData(userId, mapId, stepNumber) {
    try {
        // One server call: who, which stop, and whether THIS purchase has
        // already redeemed it (each purchase gets its own inclusions).
        const { data, error } = await supabase.rpc('scanner_lookup', {
            p_user: userId,
            p_map: parseInt(mapId),
            p_step: stepNumber,
        });
        if (error) throw error;

        if (!data.has_purchase) {
            showError('This customer hasn\'t purchased this Avencha.');
            return;
        }

        const step = data.step || {};
        currentRedemptionData = {
            userId,
            mapId,
            stepNumber,
            userName: data.user_name || 'Customer',
            mapName: data.map_name || 'Unknown Map',
            stepLocation: step.location || 'Unknown Location',
            inclusionTitle: step.inclusion_title || '',
            inclusionOptions: (step.inclusion_options || '').replace(/,/g, '<br>'),
            substitutions: step.substitutions || '',
            paymentDate: formatDate(data.purchase_date) || 'Unknown',
            isAlreadyRedeemed: !!data.redeemed_at,
            redemptionDate: formatDate(data.redeemed_at) || 'Not redeemed yet',
        };

        displayRedemptionData();
    } catch (error) {
        showError('Error loading redemption data: ' + error.message);
    }
}

function displayRedemptionData() {
    document.getElementById('user-id').textContent = currentRedemptionData.userName;
    document.getElementById('step-location').textContent = currentRedemptionData.stepLocation;
    document.getElementById('payment-date').textContent = currentRedemptionData.paymentDate;
    document.getElementById('redemption-date').textContent = currentRedemptionData.redemptionDate;

    // Hide button if already redeemed
    const button = document.getElementById('redeem-button');
    const disclaimer = document.getElementById('disclaimer');
    const redeemedCard = document.getElementById('redeemed-card');
    if (currentRedemptionData.isAlreadyRedeemed) {
        button.style.display = 'none';
        disclaimer.style.display = 'none';
        redeemedCard.style.display = 'block';
    }

    // Set inclusion details from database
    document.getElementById('inclusion-title').textContent = currentRedemptionData.inclusionTitle;
    document.getElementById('inclusion-options').innerHTML = currentRedemptionData.inclusionOptions;
    document.getElementById('substitutions').textContent = currentRedemptionData.substitutions;

    document.getElementById('redemption-section').classList.remove('hidden');
}

async function processRedemption() {
    if (!businessAuthenticated) {
        const authenticated = await checkBusinessPassword();
        if (!authenticated) return;
    }

    const button = document.getElementById('redeem-button');
    button.disabled = true;
    button.textContent = 'Processing...';

    try {
        const { data, error } = await supabase.rpc('scanner_redeem', {
            p_code: businessAccessCode,
            p_user: currentRedemptionData.userId,
            p_map: parseInt(currentRedemptionData.mapId),
            p_step: currentRedemptionData.stepNumber,
        });
        if (error) throw error;

        if (!data.ok) {
            const messages = {
                already_redeemed: 'Already redeemed for this purchase.',
                invalid_code: `Incorrect access code. ${FORGOT_CODE}`,
                locked: `Too many incorrect codes on this device. Please wait 15 minutes. ${FORGOT_CODE}`,
                no_purchase: 'This customer hasn\'t purchased this Avencha.',
                no_stop: 'This stop could not be found.',
            };
            if (data.error === 'invalid_code' || data.error === 'locked') businessAuthenticated = false;
            if (data.error === 'already_redeemed') {
                document.getElementById('redeemed-card').style.display = 'block';
                button.style.display = 'none';
                document.getElementById('disclaimer').style.display = 'none';
            }
            throw new Error(messages[data.error] || data.error);
        }

        // Update redemption date display and show redeemed card
        document.getElementById('redemption-date').textContent = formatDate(data.redeemed_at);
        document.getElementById('redeemed-card').style.display = 'block';
        button.style.display = 'none';
        document.getElementById('disclaimer').style.display = 'none';
    } catch (error) {
        showError('Error processing redemption: ' + error.message);
        button.disabled = false;
        button.textContent = 'TRY AGAIN';
    }
}

function showSuccess(message) {
    document.getElementById('status-message').innerHTML = `<div class="success">${message}</div>`;
}

function showError(message) {
    document.getElementById('status-message').innerHTML = `<div class="error">${message}</div>`;
}

// Auto-load redemption data from URL parameters or show dummy data
window.onload = function () {
    // Set version from config
    document.getElementById('version').textContent = `v${CONFIG.VERSION}`;
    const urlParams = new URLSearchParams(window.location.search);
    const userId = urlParams.get('user');
    const mapId = urlParams.get('map');
    const stepNumber = urlParams.get('step');

    if (userId && mapId && stepNumber) {
        // Load redemption data directly from URL
        loadRedemptionData(userId, mapId, parseInt(stepNumber));
    } else {
        // Show QR scan message
        document.querySelector('.container').innerHTML = '<img src="resources/logo.svg"><h2>Use your camera to scan a QR code to get started</h2>';
        document.getElementById('version').textContent = `v${CONFIG.VERSION}`;
    }
};