import { BadRequestException } from '@nestjs/common';
import type { ChecklistItem } from '@prisma/client';
import type { RoundAnswerDto } from './rounds.dto';

const fail = (code: string, message: string, details?: any): never => {
  throw new BadRequestException({ code, message, details });
};

/**
 * يطابق الأجوبة مع بنود الجولة كما في الفورم الأصلي: كل بند ظاهر إجباري،
 * والبند المشروط يُطلب فقط إذا تحقق شرطه ويُرفض إن لم يتحقق.
 */
export function matchAnswers(items: ChecklistItem[], answers: RoundAnswerDto[]) {
  const given = new Map(answers.map((a) => [a.itemCode, a]));
  if (given.size !== answers.length) fail('DUPLICATE_ITEM', 'بند مكرر في الأجوبة');

  const isVisible = (item: ChecklistItem) => {
    if (!item.showWhenItem) return true;
    const parent = given.get(item.showWhenItem)?.answer;
    return !!parent && item.showWhenAnswers.includes(parent);
  };
  const visible = items.filter(isVisible);

  const codes = new Set(visible.map((i) => i.code));
  const unexpected = [...given.keys()].filter((c) => !codes.has(c));
  if (unexpected.length) fail('UNEXPECTED_ITEMS', 'بنود لا تخص هذه الجولة', unexpected);

  const missing = visible.filter((i) => {
    const a = given.get(i.code);
    return i.inputType === 'EMPLOYEES' ? !a?.employeeIds?.length : !a?.answer;
  });
  if (missing.length) {
    fail('MISSING_ANSWERS', 'يجب الإجابة على كل البنود', missing.map((i) => ({ itemCode: i.code, text: i.text })));
  }

  return visible.map((item) => {
    const a = given.get(item.code)!;
    if (item.inputType === 'EMPLOYEES') return { item, answer: null, employeeIds: a.employeeIds! };
    if (!item.options.includes(a.answer!)) {
      fail('INVALID_ANSWER', 'جواب غير متاح لهذا البند', { itemCode: item.code, allowed: item.options });
    }
    return { item, answer: a.answer!, employeeIds: null };
  });
}
