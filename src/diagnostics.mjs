// Extracted from the platform's operator-facing diagnostics.
export function diagnosticReason(reason) {
  const value=String(reason||'');
  if (/HTTP[\s-]*402\b|insufficient.balance|余额不足/i.test(value)) return ['需要处理','模型账户可能需要充值；核对官方账户余额。'];
  if (/HTTP[\s-]*(?:401|403)\b|invalid.api.key|无效.*密钥/i.test(value)) return ['需要处理','检查对应模型的 API 密钥与授权。'];
  if (/HTTP[\s-]*429\b|rate.limit|限流/i.test(value)) return ['等待恢复','等待执行端退避；核对限流记录。'];
  if (/HTTP[\s-]*(?:408|5\d\d)\b|timeout|timed.out|abort|超时/i.test(value)) return ['等待恢复','检查模型或来源服务可用性，按原有重试策略执行。'];
  if (/预算|budget/i.test(value)) return ['需要关注','核对本站预算账本与预算锁定原因。'];
  if (/版权|授权|许可|原文|全文/i.test(value)) return ['需要关注','查看原文与授权证据，保留现有出版准入规则。'];
  return ['需要关注','查看原始任务记录及检查点，确认具体原因。'];
}

