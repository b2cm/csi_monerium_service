import { Low, JSONFile } from "lowdb";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import express from "express";
import cors from "cors";
import * as dotenv from "dotenv";
import { MoneriumClient } from "@monerium/sdk";
import WebSocket from "ws";
import Web3 from "web3";
import { ethers } from "ethers";
import nodemailer from "nodemailer";
import handlebars from "handlebars";
import { validateLeg, validateType } from "./validator.js";
import * as telegram from "./telegram.js";

// Implement the old require function
import { createRequire } from "module";
const require = createRequire(import.meta.url);

// node fs
const fs = require("fs");

dotenv.config();

// Smart contract ABIs
const TrainProductABI = require("./ABI/TrainProduct.json");
const EuroABI = require("./ABI/Euro.json");

// Constants
const PORT = 3002;
const PATH_DATABASE = "./database/db.json";
const IBAN = process.env.IBAN;
const RECEIVER_ADDRESS = process.env.RECEIVER_ADDRESS;
const RECEIVER = "Etherisc GmbH";

const PING_INTERVAL = 60000; // Interval in milliseconds to send ping packets (websocket)
const HEALT_CHECK_INTERVAL = 1000 * 60 * 50; // 50 minutes

// Policy pricing configuration
const PRICE = {
  small: 3,
  medium: 5,
  large: 7,
};

// Policy status definitions
const STATUS = {
  0: "payment pending",
  1: "payment received",
  2: "policy live",
  3: "delayed",
  4: "punctual",
};

// Web3 blockchain setup
const web3 = new Web3(process.env.POLYGON);
const account = web3.eth.accounts.privateKeyToAccount(process.env.PRIVATE_KEY);
// TrainProduct smart contract
const trainProductContract = new web3.eth.Contract(
  TrainProductABI,
  process.env.TRAIN_CONTRACT
);
// EURe ERC-20 token contract
const euroContract = new web3.eth.Contract(EuroABI, process.env.EURO_CONTRACT);

// Ethers provider for event listening
const provider = new ethers.providers.AlchemyProvider(
  "matic",
  process.env.ALCHEMY_POLYGON
);
const trainProductContractEvents = new ethers.Contract(
  process.env.TRAIN_CONTRACT,
  TrainProductABI,
  provider
);

// Monerium client setup
const client = new MoneriumClient("production");
await authenticateClientWithRetry();

let ws = null; // WebSocket connection, global variable
const pingInterval = setInterval(sendPing, PING_INTERVAL);
let processedOrdersByWebsocket = []; // Track order IDs processed by websocket
connectWebSocket(); // Initialize websocket connection

// Email transporter configuration
var mailTransporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.MAIL_ADDRESS,
    pass: process.env.MAIL_PW,
  },
});

// Database setup
const __dirname = dirname(fileURLToPath(import.meta.url));
const file = join(__dirname, PATH_DATABASE);
const adapter = new JSONFile(file);
const db = new Low(adapter);
await db.read();
db.data ||= {};
await db.write();

// Express server setup
const app = express();
app.use(express.json());
app.use(
  cors({
    origin: "*",
    methods: ["GET", "POST"],
    allowedHeaders: ["Content-Type"],
  })
);

app.listen(PORT, () => {
  console.log(`Server started! Listening on port ${PORT}!`);
});

// Start health check interval
const healthCheckInterval = setInterval(healthCheck, HEALT_CHECK_INTERVAL);

/**
 * Performs system health checks and maintenance tasks
 */
async function healthCheck() {
  console.log("Executing health check (" + telegram.getTime() + ")");

  // Re-authenticate with Monerium
  await authenticateClientWithRetry();

  // Reconnect WebSocket
  ws.terminate();
  connectWebSocket();

  // Check for missed orders in the last 50 minutes
  checkForMissedOrders();
}

/**
 * Authenticates Monerium client with retry mechanism
 */
async function authenticateClientWithRetry() {
  let authenticated = false;
  let retryCount = 0;
  const maxRetries = 10; // Maximum number of retry attempts

  while (!authenticated && retryCount < maxRetries) {
    try {
      // Attempt to authenticate the client
      await client.auth({
        client_id: process.env.CLIENT_ID,
        client_secret: process.env.CLIENT_SECRET,
      });

      // Authentication succeeded
      authenticated = true;
      console.log("Client authenticated successfully");
    } catch (error) {
      // Authentication failed, log the error
      console.error("Authentication error:", error.message);

      // Increment the retry count
      retryCount++;

      // Delay before the next retry (5 seconds)
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }

  if (!authenticated) {
    console.log("Failed to authenticate after multiple retries");
    process.exit(1);
  }
}

/**
 * Establishes WebSocket connection to Monerium for real-time order updates
 */
function connectWebSocket() {
  let accessToken = client.bearerProfile.access_token;

  ws = new WebSocket(
    "wss://api.monerium.app/orders?access_token=" + accessToken
  );

  // WebSocket event handlers
  ws.onopen = () => {
    console.log("Connected to the WebSocket server");
  };

  ws.on("pong", () => {
    console.log("Received pong from server (" + telegram.getTime() + ")");
  });

  // Handle incoming payment orders from Monerium
  ws.onmessage = async function (msg) {
    let order = JSON.parse(msg.data);
    handleOrder(order);
  };

  ws.onclose = (event) => {
    if (event.code === 1000) {
      console.log("WebSocket connection closed gracefully");
    } else {
      console.log(
        "WebSocket connection closed with error:",
        event.code,
        event.reason
      );
      attemptReconnectWebsocket();
    }
  };

  ws.onerror = (error) => {
    console.error("WebSocket error:", error.message);
    attemptReconnectWebsocket();
  };
}

/**
 * Sends ping to WebSocket server to keep connection alive
 */
function sendPing() {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.ping(); // Send a ping message to the server
  }
}

/**
 * Attempts to reconnect WebSocket after connection loss
 */
function attemptReconnectWebsocket() {
  if (
    ws &&
    (ws.readyState === WebSocket.CLOSING ||
      ws.readyState === WebSocket.CONNECTING)
  ) {
    // WebSocket is already closing or reconnecting; do nothing
    return;
  }

  // Clear the existing WebSocket instance
  ws = null;

  // Attempt reconnection after a 5 second delay
  setTimeout(() => {
    connectWebSocket(); // Reconnect
  }, 5000);
}

/**
 * Checks for orders that may have been missed by WebSocket
 */
async function checkForMissedOrders() {
  console.log("Checking for missed orders");

  // Timestamp of 50 minutes ago
  const timestamp = new Date(Date.now() - HEALT_CHECK_INTERVAL);

  // Get all Monerium orders
  let orders = await client.getOrders();

  // Filter orders that occurred in the last 50 minutes
  let latestOrders = orders.filter(
    (order) =>
      order.meta.state === "processed" &&
      order.kind == "issue" &&
      new Date(order.meta.processedAt) > timestamp
  );

  // Check if any latest orders were not processed by WebSocket
  for (const order of latestOrders) {
    // Check if order was NOT processed
    if (!processedOrdersByWebsocket.includes(order.id)) {
      console.log("Handling missed order (" + order.id + ")");

      handleOrder(order); // Handle the missed order

      // Note: handleOrder pushes the ID to processedOrdersByWebsocket array
    }
  }

  processedOrdersByWebsocket = []; // Reset the array
}

/**
 * API endpoint to request a new policy
 */
app.post("/requestPolicy", async (req, res) => {
  let journey = req.body.journey;
  let type = req.body.type;
  let mail = req.body.mail;

  // Validate input
  if (journey == undefined || type == undefined || mail == undefined) {
    res.status(400).send("Invalid input");
    return;
  }

  let messages = [];

  // Validate journey data
  for (let leg in journey) {
    const { error, value } = validateLeg(journey[leg]);
    if (error != undefined) {
      error.details.forEach((detail) => {
        messages.push(detail.message);
      });
    }
  }

  // Validate policy type
  const { error, value } = validateType({ type: type });
  if (error != undefined) {
    error.details.forEach((detail) => {
      messages.push(detail.message);
    });
  }

  // Note: Email validation skipped - user's responsibility for correct email
  // ToDo: Add email validation

  // Return errors if validation failed
  if (messages.length != 0) {
    console.log(messages);
    res.status(400).send("Invalid input");
    return;
  }

  // All validation passed
  console.log("New policy request; waiting for payment..");

  // read db
  await db.read();

  // Generate unique identifier for policy request
  // 24 characters, 5 digits = 7,962,624 possible combinations
  // Possible switch to UUIDs later
  let keys = Object.keys(db.data);
  let id;
  do {
    id = generateIdentifier();
  } while (keys.indexOf(id) != -1);

  let newEntry = {
    [id]: {
      journey: journey,
      type: type,
      mail: mail,
      status: STATUS[0],
    },
  };

  Object.assign(db.data, newEntry);

  await db.write();

  // Determine price based on policy type
  let price;
  switch (type) {
    case "small":
      price = PRICE.small;
      break;
    case "medium":
      price = PRICE.medium;
      break;
    case "large":
      price = PRICE.large;
      break;
  }

  // Send payment instructions to client
  let result = {
    receiver: RECEIVER,
    iban: IBAN,
    memo: id,
    price: price,
  };

  // Log to Telegram
  telegram.newPolicyRequest(id, journey, type, price);

  return res.status(200).send(result);
});

/**
 * Processes incoming payment orders from Monerium
 */
async function handleOrder(order) {
  if (order.kind == "issue" && order.meta.state == "processed") {

    // TODO: In production, only store the orderId to retrieve all relevant
    // information from Monerium when needed. This ensures we don't store
    // sensitive customer data on our system for privacy and compliance.

    let orderId = order.id;
    let amount = order.amount;
    let [firstName, lastName] = handleName(order.counterpart.details.name);
    let iban = order.counterpart.identifier.iban;
    let memo = order.memo;
    let processId = "";
    let payout = "";
    let delay = "";

    // Track this order as processed
    processedOrdersByWebsocket.push(orderId);

    console.log(
      "Received payment (" + amount + "€ with reference " + memo + ")"
    );

    // Get policy request from database
    await db.read();

    let request = db.data[memo];

    // Validate payment details
    if (
      (await checkPayment(request, amount, firstName, lastName, iban, memo)) ==
      false
    ) {
      return;
    }

    let addData = {
      orderId: orderId,
      firstName: firstName,
      lastName: lastName,
      iban: iban,
      processId: processId,
      payout: payout,
      delay: delay,
    };

    request.status = STATUS[1];

    Object.assign(request, addData);

    await db.write();

    // Log successful payment to Telegram
    telegram.newSuccessfulPayment(memo, request.journey, amount);

    applyForPolicy(memo);
  }
}

/**
 * Validates payment details and handles refunds for invalid payments
 */
async function checkPayment(request, amount, firstName, lastName, iban, memo) {
  let check = true;
  let note = "Rueckzahlung traindelay io: ";

  // Invalid memo/reference
  if (!(memo in db.data)) {
    console.log("Unable to find memo; sending money back..");
    note += "Fehlerhafte Referenz";
    check = false;
  }

  // Wrong payment amount
  else if (amount != PRICE[request.type]) {
    console.log("Wrong amount; sending money back..");
    note += "Fehlerhafter Betrag";
    check = false;
    sendMail(memo, "errorAmount");
  }

  // Payment for already processed request
  else if (request.status != STATUS[0]) {
    console.log("Request already paid; sending money back..");
    note += "Referenz wurde bereits bezahlt";
    check = false;
    sendMail(memo, "errorAlreadyPaid");
  }

  // Payment sent too late (less than 25 hours before departure)
  else if (
    (retrieveDepartureDate(request.journey) - new Date()) / 1000 / 60 / 60 <
    25
  ) {
    console.log("Payment too late; sending money back..");
    note += "Zahlung zu spaet";
    check = false;
  }

  if (!check) {
    createOrder(iban, firstName, lastName, amount, note);

    // Log error to Telegram
    telegram.newErrorPayment(note);
    return false;
  } else {
    return true;
  }
}

/**
 * Creates a policy by calling the smart contract
 */
async function applyForPolicy(id) {
  let data = db.data[id];

  let journey = data.journey;

  let type; // 0 = small, 1 = medium, 2 = large
  switch (data.type) {
    case "small":
      type = 0;
      break;
    case "medium":
      type = 1;
      break;
    case "large":
      type = 2;
      break;
  }

  let arrivalTimestamp = retrieveArrivalTimestamp(journey);

  let encodedJourney = encodeJourney(journey);

  await createAllowance(PRICE[data.type]); // Create ERC-20 allowance for treasury

  // Call applyForPolicy() on smart contract
  const tx = {
    from: account.address,
    to: process.env.TRAIN_CONTRACT,
    gas: 3000000,
    data: trainProductContract.methods
      .applyForPolicy(encodedJourney, type, arrivalTimestamp, id)
      .encodeABI(),
  };

  const signedTx = await web3.eth.accounts.signTransaction(
    tx,
    account.privateKey
  );

  let promise = web3.eth
    .sendSignedTransaction(signedTx.rawTransaction)
    .on("receipt", function (receipt) {
      return receipt;
    });

  let result = await promise;

  let txHash = result.transactionHash;

  console.log('Executed applyForPolicy; waiting for Event "LogPolicyCreated"');

  console.log("\tTx hash: " + txHash);
}

/**
 * Creates ERC-20 token allowance for treasury contract
 */
async function createAllowance(amount) {
  let amountWei = web3.utils.toWei(amount.toString(), "ether");

  // Create transaction
  const tx = {
    from: account.address,
    to: process.env.EURO_CONTRACT,
    gas: 300000,
    data: euroContract.methods
      .approve(process.env.TREASURY_CONTRACT, amountWei)
      .encodeABI(),
  };

  // Sign transaction
  const signedTx = await web3.eth.accounts.signTransaction(
    tx,
    account.privateKey
  );

  let promise = web3.eth
    .sendSignedTransaction(signedTx.rawTransaction)
    .on("receipt", function (receipt) {
      return receipt;
    });

  let result = await promise;

  let txHash = result.transactionHash;

  console.log("Created allowance (" + amount + " EUR) for treasury contract");

  console.log("\tTx hash: " + txHash);
}

// Smart Contract Event Listeners

/**
 * Handles LogPolicyCreated event - saves policy details and sends confirmation
 */
trainProductContractEvents.on(
  "LogPolicyCreated",
  async (processId, customer, price, payout, journey, metaData, event) => {
    if (customer == account.address) {
      let priceEuro = web3.utils.fromWei(price.toString(), "ether");
      let payoutEuro = web3.utils.fromWei(payout.toString(), "ether");
      let txHash = event.transactionHash;

      console.log('Event "LogPolicyCreated" received');
      console.log("\tPrice: " + priceEuro + " EUR");
      console.log("\tPayout: " + payoutEuro + " EUR");
      console.log("\tProcess ID: " + processId);
      console.log("\tTx hash: " + txHash);

      await db.read();

      let data = db.data[metaData];

      data.processId = processId; // save processId
      data.payout = payoutEuro; // save payout
      data.status = STATUS[2]; // set status to "active"
      data.policyCreatedTxHash = txHash; // save txHash

      await db.write();

      // Log to Telegram
      telegram.newPolicyCreated(
        metaData,
        data.journey,
        priceEuro,
        payoutEuro,
        processId,
        txHash
      );

      // Send confirmation email
      sendMail(metaData, "policy");
    }
  }
);

/**
 * Handles LogPayoutTransferred event - processes payout for delayed trains
 */
trainProductContractEvents.on(
  "LogPayoutTransferred",
  async (customer, processId, claimId, payoutId, amountWei, delay, event) => {
    if (customer == account.address) {
      console.log('Event "LogPayoutTransferred" received');
      console.log("\tDelay: " + delay.toString() + " min");
      console.log(
        "\tPayout: " +
          web3.utils.fromWei(amountWei.toString(), "ether") +
          " EUR"
      );

      await db.read();

      // Find policy by process ID
      let [id, data] = Object.entries(db.data).find(
        ([key, policy]) => policy.processId == processId
      );

      data.status = STATUS[3]; // Set status to "delayed"
      data.delay = delay.toString(); // Save delay time

      await db.write();

      // Convert amount from wei to ether
      let amount = web3.utils.fromWei(amountWei.toString(), "ether");

      let memo =
        "Payout for delayed train (" +
        delay.toString() +
        " min) on " +
        retrieveStops(data.journey);

      // Memo must be between 5 and 140 characters
      if (memo.length > 140) {
        memo = memo.substring(0, 140); // Truncate to 140 characters
      }

      // Remove special characters for Monerium compatibility
      memo = await sanitizeString(memo);

      await createOrder(data.iban, data.firstName, data.lastName, amount, memo);

      // Log to Telegram
      telegram.newPayoutTransferred(
        id,
        processId,
        data.journey,
        PRICE[data.type],
        data.payout,
        data.delay
      );

      // Send payout email
      sendMail(id, "payout");
    }
  }
);

/**
 * Handles LogPolicyExpiredWithoutPayout event - processes punctual trains
 */
trainProductContractEvents.on(
  "LogPolicyExpiredWithoutPayout",
  async (customer, processId, delay, event) => {
    if (customer == account.address) {
      console.log('Event "LogPolicyExpiredWithoutPayout" received');
      console.log("\tDelay: " + delay.toString() + " min");

      await db.read();

      // Find policy by process ID
      let [id, data] = Object.entries(db.data).find(
        ([key, policy]) => policy.processId == processId
      );

      data.status = STATUS[4]; // Set status to "punctual"
      data.delay = delay.toString(); // Save delay time

      await db.write();

      // Send notification email
      sendMail(id, "payout");

      // Log to Telegram
      telegram.newExpiredPolicy(id, processId, data.journey, data.delay);
    }
  }
);

/**
 * Creates a Monerium order to send money to customers
 */
async function createOrder(iban, firstName, lastName, amount, memo) {
  const date = new Date();
  const placeOrderMessage =
    "Send EUR " + amount + " to " + iban + " at " + date.toISOString();

  // Sign message with private key
  let signature = web3.eth.accounts.sign(
    placeOrderMessage,
    account.privateKey
  ).signature;

  let order = {
    kind: "redeem",
    amount: amount.toString(),
    signature: signature,
    accountId: process.env.ACCOUNT_ID,
    address: RECEIVER_ADDRESS,
    currency: "eur",
    counterpart: {
      identifier: {
        standard: "iban",
        iban: iban,
      },
      details: {
        firstName: firstName,
        lastName: lastName,
      },
    },
    message: placeOrderMessage,
    memo: memo, // 5-140 characters required
    chain: "polygon",
    network: "mainnet",
  };

  let result = await client.placeOrder(order).catch((err) => {
    console.log(err);
    return false;
  });

  if (result != false) {
    console.log("Sent EUR " + amount + " to " + iban + " ✅");
  }

  return true;
}

/**
 * Sends email notifications to customers
 */
async function sendMail(id, template) {
  await db.read();

  let data = db.data[id];
  let amountLegs = Object.keys(data.journey).length;

  const templatePath = "templates/" + template + ".handlebars";

  // TODO: Add email with payment details when customer requests a policy.
  // This would show the same details as the user interface in case they
  // close the UI, providing a backup reference for payment information.

  // Read the Handlebars template file
  fs.readFile(templatePath, "utf8", function (err, template) {
    if (err) {
      console.log("Error reading Handlebars template:", err);
      return;
    }
    // Define dynamic variables for the template
    const templateVariables = {
      firstName: data.firstName,
      id: id,
      origin: data.journey.leg_1.start_stop,
      departureDate: data.journey.leg_1.start_date,
      departureTime: data.journey.leg_1.start_time,
      destination: data.journey["leg_" + amountLegs].arrival_stop,
      arrivalDate: data.journey["leg_" + amountLegs].arrival_date,
      arrivalTime: data.journey["leg_" + amountLegs].arrival_time,
      price: PRICE[data.type],
      payout: data.payout,
      status: data.status == "delayed" ? "verspätet" : "pünktlich",
      delay: data.delay,
      isDelayed: data.status == "delayed" ? true : false,
      txLink: "https://polygonscan.com/tx/" + data.policyCreatedTxHash,
    };

    // Compile the Handlebars template
    const compiledTemplate = handlebars.compile(template);

    // Render the template with the dynamic variables
    const htmlEmail = compiledTemplate(templateVariables);

    let mailOptions = {
      from: process.env.MAIL_ADDRESS,
      to: data.mail,
      subject:
        template == "policy"
          ? "Train Delay Bestätigung"
          : "Train Delay Information",
      html: htmlEmail,
    };

    mailTransporter.sendMail(mailOptions, function (error, info) {
      if (error) {
        console.error(error);
      } else {
        console.log("\tEmail sent to " + data.mail + " 📧");
      }
    });
  });
}

// HELPER FUNCTIONS

/**
 * Generates a unique 5-character identifier for policy references
 */
function generateIdentifier() {
  const characters = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // Exclude I, O for clarity
  let randomString = "";

  for (let i = 0; i < 5; i++) {
    const randomIndex = Math.floor(Math.random() * characters.length);
    randomString += characters.charAt(randomIndex);
  }

  return randomString;
}

/**
 * Splits full name into first and last name
 */
function handleName(name) {
  let nameArray = name.split(" ");

  let firstName = "";
  for (let i = 0; i < nameArray.length - 1; i++) {
    if (i > 0) {
      firstName += " ";
    }
    firstName += nameArray[i];
  }

  let lastName = nameArray[nameArray.length - 1];

  return [firstName, lastName];
}

/**
 * Sanitizes strings for Monerium compatibility (removes special characters)
 */
async function sanitizeString(inputString) {
  // Replace German umlauts with ASCII equivalents
  let sanitizedString = inputString
    .replace(/ä/g, "ae")
    .replace(/ü/g, "ue")
    .replace(/ö/g, "oe")
    .replace(/ß/g, "ss");

  // Remove special characters using regular expression
  sanitizedString = sanitizedString.replace(/[^\w\s]/gi, "");

  return sanitizedString;
}

/**
 * Extracts arrival timestamp from journey data for smart contract
 */
function retrieveArrivalTimestamp(_journey) {
  // Get last leg of the journey
  const amountLegs = Object.keys(_journey).length;
  const arrivalLeg = _journey["leg_" + amountLegs];

  if (arrivalLeg) {
    // Create arrival date object
    const arrivalDate = new Date(arrivalLeg.arrival_date);

    // Merge time from arrival_time field
    const arrivalTime = arrivalLeg.arrival_time;
    arrivalDate.setHours(arrivalTime.split(":")[0]);
    arrivalDate.setMinutes(arrivalTime.split(":")[1]);

    let timestamp = arrivalDate.getTime() / 1000;

    return timestamp;
  } else {
    throw new Error("Missing Data");
  }
}

/**
 * Extracts departure date from journey data
 */
function retrieveDepartureDate(_journey) {
  // Get first leg of the journey
  const departureLeg = _journey["leg_" + 1];

  if (departureLeg) {
    // Create departure date object
    const departureDate = new Date(departureLeg.start_date);

    // Merge time from start_time field
    const departureTime = departureLeg.start_time;
    departureDate.setHours(departureTime.split(":")[0]);
    departureDate.setMinutes(departureTime.split(":")[1]);

    return departureDate;
  } else {
    throw new Error("Missing Data");
  }
}

/**
 * Encodes journey data for smart contract consumption
 */
function encodeJourney(journey) {
  const length = Object.keys(journey).length;
  const a = [];
  let p = "";

  for (let i = 1; i <= length; i++) {
    const leg = journey["leg_" + i];
    a.push(leg.train);
    a.push(leg.start_stop);
    a.push(leg.start_time);
    a.push(leg.start_date);
    a.push(leg.arrival_stop);
    a.push(leg.arrival_time);
    a.push(leg.arrival_date);
  }

  a.forEach((item) => {
    p = p + item + ";";
  });

  p = p.replace(/;$/, ""); // Remove trailing semicolon
  return p;
}

/**
 * Formats journey stops into readable string
 * Example: Mittweida - Chemnitz Hbf - Leipzig Hbf - München Hbf
 */
function retrieveStops(journey) {
  let stops = "";
  stops += journey["leg_1"].start_stop; // add start_stop
  for (const leg in journey) {
    stops += " - " + journey[leg].arrival_stop;
  }
  return stops;
}
