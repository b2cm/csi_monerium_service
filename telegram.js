import Web3 from "web3";
import { Telegraf } from "telegraf";
import dotenv from "dotenv";
dotenv.config();

// Implement the old require function
import { createRequire } from "module";
const require = createRequire(import.meta.url);

// Configuration from environment variables
const chainlinkNode = process.env.CHAINLINK_NODE_ADDRESS;
const monerium = process.env.MONERIUM_ADDRESS;
const riskpoolWallet = process.env.RISKPOOL_WALLET_ADDRESS;
const riskpool = process.env.RISKPOOL_CONTRACT_ADDRESS;
const treasury = process.env.TREASURY_ADDRESS;
const userInterfaceURL = process.env.USER_INTERFACE_URL;
const trainServiceURL = process.env.TRAIN_SERVICE_URL;

const EuroABI = require("./ABI/Euro.json");
const RiskpoolABI = require("./ABI/TrainRiskpool.json");

const EXPLORER = "https://polygonscan.com/tx/";
const CHAT_ID = process.env.CHAT_ID; // Telegram chat for logging live test train delays

const bot = new Telegraf(process.env.TELEGRAM_BOT);

// Web3 setup
const web3 = new Web3(process.env.POLYGON);
// EURe ERC-20 token contract
const euroContract = new web3.eth.Contract(EuroABI, process.env.EURO_CONTRACT);
// Riskpool contract
const riskpoolContract = new web3.eth.Contract(RiskpoolABI, riskpool);

// Start Telegram bot
bot.launch();
console.log("Launched bot..");

// Send welcome message
sendMsg("Monerium-Service Logging Bot started...")

/**
 * Bot command to check system status and balances
 */
bot.hears("/check", async (ctx) => {
  let balanceChainlinkNode = await web3.eth.getBalance(chainlinkNode);
  let balanceMonerium = await web3.eth.getBalance(monerium);
  let balanceRiskpoolWallet = await euroContract.methods
    .balanceOf(riskpoolWallet)
    .call();
  let capacityRiskpool = await riskpoolContract.methods.getCapacity().call();
  let allowance = await euroContract.methods
    .allowance(riskpoolWallet, treasury)
    .call();

  let output =
    "Chainlink Node Balance: " +
    Number(web3.utils.fromWei(balanceChainlinkNode, "ether")).toFixed(2) +
    " MATIC\n" +
    "Monerium Service Balance: " +
    Number(web3.utils.fromWei(balanceMonerium, "ether")).toFixed(2) +
    " MATIC\n" +
    "Riskpool Wallet Balance: " +
    Number(web3.utils.fromWei(balanceRiskpoolWallet, "ether")).toFixed(2) +
    " EURe\n" +
    "Riskpool Capacity: " +
    Number(web3.utils.fromWei(capacityRiskpool, "ether")).toFixed(2) +
    " EURe\n" +
    "Riskpool Allowance for Payouts: " +
    Number(web3.utils.fromWei(allowance, "ether")).toFixed(2) +
    " EURe\n\n";

  try {
    const responseUserInterface = await fetch(userInterfaceURL);

    if (responseUserInterface.status === 200) {
      output += `Ping ${userInterfaceURL}... Is available (Status 200 OK)\n`;
    } else {
      output += `Ping ${userInterfaceURL}... Is not available (Status ${response.status})\n`;
    }
  } catch (error) {
    output += `Error while pinging ${userInterfaceURL}: ${error}\n`;
  }

  try {
    const responseTrainService = await fetch(trainServiceURL + "/getDelay");

    if (responseTrainService.status === 200) {
      output += `Ping ${trainServiceURL}... Is available (Status 200 OK)`;
    } else {
      output += `Ping ${trainServiceURL}... Is not available (Status ${response.status})`;
    }
  } catch (error) {
    output += `Error while pinging ${trainServiceURL}: ${error}`;
  }

  output +=
    "\n\nChainlink Automation: <link here>";

  sendMsg(output);
});

/**
 * Logs a new policy request sent from website, waiting for payment
 */
export function newPolicyRequest(id, journey, type, price) {
  const stops = retrieveStops(journey);

  const output =
    "*New Policy Request*\n\n" +
    "*Time*: " +
    getTime() +
    "\n" +
    "*ID*: " +
    id +
    "\n" +
    "*Journey*: " +
    stops +
    "\n" +
    "*Departure*: " +
    retrieveDepartureDateString(journey) +
    "\n" +
    "*Type*: " +
    type +
    " (" +
    price +
    "€)\n" +
    "_Waiting for SEPA payment..._";

  sendMsg(output);
}

/**
 * Logs payments that fail validation (wrong amount, wrong memo, etc.)
 */
export function newErrorPayment(reason) {
  const output =
    "*Received SEPA Payment with Error*\n\n" +
    "*Time*: " +
    getTime() +
    "\n" +
    "*Reason*: " +
    reason +
    "\n" +
    "_Sending money back to sender..._";

  sendMsg(output);
}

/**
 * Logs successful SEPA payment and policy purchase initiation
 */
export function newSuccessfulPayment(id, journey, amount) {
  const stops = retrieveStops(journey);

  const output =
    "*Received SEPA Payment with Success*\n\n" +
    "*Time*: " +
    getTime() +
    "\n" +
    "*ID*: " +
    id +
    "\n" +
    "*Amount*: " +
    amount +
    "€\n" +
    "*Journey*: " +
    stops +
    "\n" +
    "*Departure*: " +
    retrieveDepartureDateString(journey) +
    "\n" +
    "_Buying policy, waiting for event LogPolicyCreated..._";

  sendMsg(output);
}

/**
 * Logs successful policy creation on blockchain and checks riskpool capacity
 */
export async function newPolicyCreated(
  id,
  journey,
  price,
  payout,
  processId,
  txHash
) {
  let stops = retrieveStops(journey);

  let capacityRiskpool = await riskpoolContract.methods.getCapacity().call();
  let capacityRiskpoolFixed = Number(
    web3.utils.fromWei(capacityRiskpool, "ether")
  ).toFixed(2);

  const output =
    "*Policy Created Successfully (LogPolicyCreated)*\n\n" +
    "*Time*: " +
    getTime() +
    "\n" +
    "*ID*: " +
    id +
    "\n" +
    "*Journey*: " +
    stops +
    "\n" +
    "*Departure*: " +
    retrieveDepartureDateString(journey) +
    "\n" +
    "*Price*: " +
    price +
    "€\n" +
    "*Payout*: " +
    payout +
    "€\n" +
    "*Riskpool Capacity*: " +
    capacityRiskpoolFixed +
    " EURe \n" +
    "*Process ID*: " +
    processId +
    "\n" +
    "*Transaction*: " +
    EXPLORER +
    txHash +
    "\n" +
    "_Waiting for train arrival..._";

  sendMsg(output);

  if (capacityRiskpoolFixed < 100) {
    let alert =
      "*Riskpool Capacity is below 100 EURe*\n\n" +
      "Riskpool Capacity: " +
      capacityRiskpoolFixed +
      " EURe\n";

    sendMsg(alert);
  }
}

/**
 * Logs policy expiration with payout due to train delay
 */
export function newPayoutTransferred(
  id,
  processId,
  journey,
  price,
  payout,
  delay
) {
  let stops = retrieveStops(journey);

  const output =
    "*Policy Expired (Train Delayed)*\n\n" +
    "*Time*: " +
    getTime() +
    "\n" +
    "*ID*: " +
    id +
    "\n" +
    "*Process ID*: " +
    processId +
    "\n" +
    "*Journey*: " +
    stops +
    "\n" +
    "*Price*: " +
    price +
    "€\n" +
    "*Payout*: " +
    payout +
    "€\n" +
    "*Delay*: " +
    delay +
    " min\n" +
    "_Sending SEPA payment to customer..._";

  sendMsg(output);
}

/**
 * Logs policy expiration without payout due to punctual train
 */
export function newExpiredPolicy(id, processId, journey, delay) {
  let stops = retrieveStops(journey);

  const output =
    "*Policy Expired (Train Punctual)*\n\n" +
    "*Time*: " +
    getTime() +
    "\n" +
    "*ID*: " +
    id +
    "\n" +
    "*Process ID*: " +
    processId +
    "\n" +
    "*Journey*: " +
    stops +
    "\n" +
    "*Delay*: " +
    delay +
    " min\n" +
    "_Train was punctual, no further action..._";

  sendMsg(output);
}

/**
 * Sends a message to the configured Telegram chat
 */
function sendMsg(msg) {
  bot.telegram
    .sendMessage(CHAT_ID, format(msg), {
      parse_mode: "MarkdownV2",
      disable_web_page_preview: true,
    })
    .catch((err) => {
      throw new Error(err.message);
    });
}

/**
 * Escapes special characters for Telegram MarkdownV2 format
 */
function format(text) {
  text = text.replaceAll(".", "\\.");
  text = text.replaceAll("[", "\\[");
  text = text.replaceAll("]", "\\]");
  text = text.replaceAll("!", "\\!");
  text = text.replaceAll("?", "\\?");
  text = text.replaceAll(":", "\\:");
  text = text.replaceAll("%", "\\%");
  text = text.replaceAll("+", "\\+");
  text = text.replaceAll("&", "\\&");
  text = text.replaceAll("$", "\\$");
  text = text.replaceAll("-", "\\-");
  text = text.replaceAll("{", "\\{");
  text = text.replaceAll("}", "\\}");
  text = text.replaceAll("(", "\\(");
  text = text.replaceAll(")", "\\)");

  return text;
}

/**
 * Returns current timestamp formatted for German locale
 */
export function getTime() {
  const options = {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  };
  const time = new Date().toLocaleDateString("de-DE", options);
  return time;
}

/**
 * Formats journey stops into a readable string
 * Example: Mittweida - Chemnitz Hbf - Leipzig Hbf - München Hbf
 */
function retrieveStops(journey) {
  let stops = "";
  stops += journey["leg_1"].start_stop; // Add start_stop
  for (const leg in journey) {
    stops += " - " + journey[leg].arrival_stop;
  }
  return stops;
}

/**
 * Extracts and formats the departure date/time from a journey object
 */
function retrieveDepartureDateString(_journey) {
  // Get first leg of the journey
  const departureLeg = _journey["leg_" + 1];

  if (departureLeg) {
    // Create departure date object
    const departureDate = new Date(departureLeg.start_date);

    // Merge time from start_time field
    const departureTime = departureLeg.start_time;
    departureDate.setHours(departureTime.split(":")[0]);
    departureDate.setMinutes(departureTime.split(":")[1]);

    const options = {
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    };

    return departureDate.toLocaleDateString("de-DE", options);
    // Example: 19. September 2023 um 15:50:00
  } else {
    throw new Error("Missing Data");
  }
}
