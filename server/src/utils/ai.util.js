const { generateJsonWithFallback } = require('../modules/ai/aiProvider.service');

async function generateJson(systemInstruction, input) {
  const result = await generateJsonWithFallback(systemInstruction, input);
  return result?.data || null;
}

module.exports = { generateJson };
