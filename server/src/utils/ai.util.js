const { GoogleGenAI } = require('@google/genai');
const { gemini } = require('../config/env');

async function generateJson(systemInstruction, input) {
  if (!gemini.apiKey) return null;
  try {
    const ai = new GoogleGenAI({ apiKey: gemini.apiKey, httpOptions: { timeout: 10000 } });
    const result = await ai.models.generateContent({
      model: gemini.model,
      contents: JSON.stringify(input),
      config: { responseMimeType: 'application/json', temperature: 0.1, systemInstruction }
    });
    return JSON.parse(result.text);
  } catch {
    return null;
  }
}

module.exports = { generateJson };
