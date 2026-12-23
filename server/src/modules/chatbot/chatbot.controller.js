const { endpoint } = require('../../utils/http.util');
const { chat } = require('./chatbot.service');

exports.chatWithAssistant = endpoint(async req => ({ data: await chat(req.body?.message) }));
