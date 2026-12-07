'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const Ajv = require('ajv');
const Ajv2020 = require('ajv/dist/2020');

try {
  const { schema, args } = workerData;
  const options = { strict: false, validateFormats: false, ownProperties: true, addUsedSchema: false };
  const Validator = typeof schema.$schema === 'string' && schema.$schema.includes('draft-07') ? Ajv : Ajv2020;
  const validate = new Validator(options).compile(schema);
  if (validate.$async) parentPort.postMessage('此工具的参数结构暂无法校验');
  else if (validate(args)) parentPort.postMessage(null);
  else {
    const error = validate.errors?.[0];
    parentPort.postMessage('工具参数不符合要求' + (error ? '。' + (error.instancePath + ' ' + error.message).slice(0, 200) : ''));
  }
} catch {
  parentPort.postMessage('此工具的参数结构暂无法校验，请联系工具开发者');
}
