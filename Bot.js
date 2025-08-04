const crypto = require('crypto');
const axios = require('axios');

// Configuration for Kraken API
const API_KEY = '2J/amVE61y0K0k34qVduE2fSiQTMpppw6Y+K+b+qt9zk7o+UvtBQTwBq';
const API_SECRET = '6CEQlIa0+YrlxBXWAfdvkpcCpVK3UT5Yidpg/o/36f60WWETLU1bU1jJwHK14LqFJq1T3FRj1Pdj/kk8zuhRiUJi';
const BASE_URL = 'https://futures.kraken.com';
const DEEPSEEK_API_KEY = 'sk-ae85860567f8462b95e774393dfb5dc3'; // Replace with actual key
const DEEPSEEK_CHAT_API = 'https://api.deepseek.com/v1/chat/completions'; // Verify correct endpoint

// Generate nonce
let nonceCounter = 0;
function createNonce() {
  const timestamp = Date.now();
  return timestamp + ('0000' + nonceCounter++).slice(-5);
}

// Sign request
function signRequest(endpoint, nonce, postData = '') {
  const path = endpoint.startsWith('/derivatives') 
    ? endpoint.slice('/derivatives'.length)
    : endpoint;
  const message = postData + nonce + path;
  const hash = crypto.createHash('sha256').update(message).digest();
  const secretDecoded = Buffer.from(API_SECRET, 'base64');
  const hmac = crypto.createHmac('sha512', secretDecoded);
  return hmac.update(hash).digest('base64');
}

// Fetch BTC price data
async function fetchKrakenDailyBTCData(pair = 'XBTUSD', days = 30) {
  try {
    const since = Math.floor((Date.now() - (days * 24 * 60 * 60 * 1000)) / 1000);
    const response = await axios.get(
      `https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=1440&since=${since}`
    );
    const data = response.data;
    
    if (data.error && data.error.length > 0) {
      console.error('Kraken API error:', data.error);
      return null;
    }
    
    const resultKey = Object.keys(data.result)[0];
    const ohlcData = data.result[resultKey];
    
    return ohlcData.map(item => {
      const [time, open, high, low, close, vwap, volume, count] = item.map(Number);
      return {
        date: new Date(time * 1000).toISOString().split('T')[0],
        timestamp: time,
        open,
        high,
        low,
        close,
        vwap,
        volume,
        count
      };
    });
  } catch (error) {
    console.error('Error fetching Kraken OHLC data:', error.message);
    return null;
  }
}

// Fetch open positions
async function getOpenPositions() {
  const endpoint = '/derivatives/api/v3/openpositions';
  const nonce = createNonce();
  const authent = signRequest(endpoint, nonce);

  const headers = {
    'APIKey': API_KEY,
    'Nonce': nonce,
    'Authent': authent,
    'Content-Type': 'application/json'
  };

  try {
    const response = await axios.get(BASE_URL + endpoint, { headers });
    return response.data;
  } catch (error) {
    console.error('Error fetching positions:', error.response?.data || error.message);
    throw error;
  }
}

// Fetch account funds
async function getFuturesFunds() {
  const endpoint = '/derivatives/api/v3/accounts';
  const nonce = createNonce();
  const authent = signRequest(endpoint, nonce);

  const headers = {
    'APIKey': API_KEY,
    'Nonce': nonce,
    'Authent': authent,
    'Content-Type': 'application/json'
  };

  try {
    const response = await axios.get(BASE_URL + endpoint, { headers });
    return response.data;
  } catch (error) {
    console.error('Error fetching funds:', error.response?.data || error.message);
    throw error;
  }
}

// Send data to DeepSeek for analysis
async function sendToDeepSeek(btcData, positions, funds) {
  try {
    // Prepare the prompt with all the data
    const prompt = {
      role: "user",
      content: `analyze this data, you are a trading bot, you are to generate profit, your actions may include send_order(buy/sell, amount in BTC) or wait(minutes), you may not deviate from this syntax, after execution you will be called again with an updated database.
                
                BTC Price Data (last 30 days): ${JSON.stringify(btcData)}
                
                Current Positions: ${JSON.stringify(positions.openPositions || [])}
                
                Account Balances: ${JSON.stringify(funds.accounts || {})}
                `
    };

    // Send to DeepSeek Chat API
    const response = await axios.post(DEEPSEEK_CHAT_API, {
      model: "deepseek-chat",
      messages: [prompt],
      temperature: 0.3
    }, {
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${DEEPSEEK_API_KEY}`
      }
    });

    const analysis = response.data.choices[0]?.message?.content;
    return analysis;
  } catch (error) {
    console.error('Error sending data to DeepSeek:', error.response?.data || error.message);
    throw error;
  }
}

// Function to place an order
async function sendOrder(orderType, symbol, side, size, limitPrice = '', stopPrice = null, clientOrderId = null) {
  const endpoint = '/derivatives/api/v3/sendorder';
  const nonce = createNonce();
  
  // Build the form-urlencoded data string
  let data = `orderType=${orderType}&symbol=${symbol}&side=${side}&size=${size}`;
  if (limitPrice) data += `&limitPrice=${limitPrice}`;
  if (stopPrice) data += `&stopPrice=${stopPrice}`;
  if (clientOrderId) data += `&cliOrdId=${clientOrderId}`;
  
  const authent = signRequest(endpoint, nonce, data);
  
  const headers = {
    'Accept': 'application/json',
    'APIKey': API_KEY,
    'Nonce': nonce,
    'Authent': authent,
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': data.length.toString()
  };
  
  try {
    const response = await axios.post(BASE_URL + endpoint, data, { headers });
    console.log('Order placed successfully:', response.data);
    return response.data;
  } catch (error) {
    console.error('Error placing order:', error.response ? error.response.data : error.message);
    throw error;
  }
}

/**
 * Parses a trading bot response and executes any commands found
 * @param {string} response - The full response text from the trading bot
 */
async function parseAndExecuteBotResponse(response) {
    // Look for wait commands
    const waitCommandMatch = response.match(/wait\((\d+)\)/i);
    if (waitCommandMatch) {
        const minutesToWait = parseInt(waitCommandMatch[1]);
        console.log(`Executing wait command: Waiting for ${minutesToWait} minutes...`);
        
        // Convert minutes to milliseconds
        const millisecondsToWait = minutesToWait * 60 * 1000;
        
        await new Promise(resolve => setTimeout(resolve, millisecondsToWait));
        console.log(`Wait period of ${minutesToWait} minutes complete. Resuming operations...`);
        return { command: 'wait', duration: minutesToWait };
    }
    
    // Look for send_order commands
    const orderCommandMatch = response.match(/send_order\((buy|sell),\s*([\d.]+)\s*BTC\)/i);
    if (orderCommandMatch) {
        const side = orderCommandMatch[1].toLowerCase();
        const size = parseFloat(orderCommandMatch[2]);
        
        console.log(`Executing order command: ${side} ${size} BTC`);
        
        try {
            const result = await sendOrder(
                'mkt',          // market order
                'PF_XBTUSD',     // BTC perpetual
                side,            // buy or sell
                size,            // amount in BTC
                ''               // empty for market order
            );
            return { command: 'send_order', side, size, result };
        } catch (error) {
            console.error('Failed to execute order:', error);
            return { command: 'send_order', side, size, error: error.message };
        }
    }
    
    // If no commands found
    console.log("No executable commands found in response.");
    return { command: null };
}

// Main function
async function main() {
  try {
    console.log('Fetching Kraken data and analyzing with DeepSeek...');
    
    // Fetch all data in parallel
    const [btcData, positions, funds] = await Promise.all([
      fetchKrakenDailyBTCData(),
      getOpenPositions(),
      getFuturesFunds()
    ]);

    // Send data to DeepSeek for analysis
    const analysis = await sendToDeepSeek(btcData, positions, funds);
    
    console.log('\nDeepSeek Trading Recommendation:');
    console.log(analysis);

    // Execute the recommended actions
    const executionResults = await parseAndExecuteBotResponse(analysis);
    console.log('\nExecution Results:', executionResults);

  } catch (error) {
    console.error('Error in main execution:', error);
  }
}

// Run the bot
main();
