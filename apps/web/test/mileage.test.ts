import { describe, expect, it } from 'vitest';
import { checkMileage, mileageError, mileageQuestion, parseMileage } from '@/lib/mileage-core';

/** เลขไมล์รายครั้งที่เข้ารับบริการ (12 ธ.ค. 2569) — กติกาไม่ต่อฐานข้อมูล */
const prev = { mileage: 120_000, docDate: '2026-11-01', docNo: 'RC6911000001' };
const next = { mileage: 150_000, docDate: '2026-12-20', docNo: 'RC6912000009' };

describe('อ่านเลขไมล์ที่พิมพ์', () => {
  it('รับรูปแบบที่คนพิมพ์จริง', () => {
    expect(parseMileage('123,456')).toBe(123456);
    expect(parseMileage('123456 กม.')).toBe(123456);
    expect(parseMileage(' 98 765 ')).toBe(98765);
    expect(parseMileage('')).toBeNull();
    expect(parseMileage('-')).toBeNull();
    expect(parseMileage(null)).toBeNull();
  });
});

describe('ตรวจเลขไมล์เทียบประวัติ', () => {
  it('มากกว่าครั้งก่อน = ผ่าน · รถยังไม่เคยเข้ามา = ผ่านทุกค่า', () => {
    expect(checkMileage(130_000, prev, null).status).toBe('ok');
    expect(checkMileage(5, null, null).status).toBe('ok');
    expect(checkMileage(null, null, null).status).toBe('ok');
  });

  it('น้อยกว่าครั้งก่อน = บันทึกไม่ได้ พร้อมบอกใบและเลขไมล์ครั้งก่อน', () => {
    const c = checkMileage(119_999, prev, null);
    expect(c.status).toBe('below');
    expect(mileageError(c)).toContain('ไม่น้อยกว่าครั้งก่อน');
    expect(mileageError(c)).toContain('RC6911000001');
    expect(mileageError(c)).toContain('120,000 กม.');
  });

  it('เท่าครั้งก่อน = ถามยืนยัน "ใช้เลขไมล์เดิมถูกต้องหรือไม่" (ไม่ใช่ข้อผิดพลาด)', () => {
    const c = checkMileage(120_000, prev, null);
    expect(c.status).toBe('same');
    expect(mileageError(c)).toBeNull();
    expect(mileageQuestion(c)?.title).toBe('ใช้เลขไมล์เดิมถูกต้องหรือไม่');
  });

  it('ไม่ได้กรอกทั้งที่รถเคยเข้ามา = ถามยืนยัน', () => {
    const c = checkMileage(null, prev, null);
    expect(c.status).toBe('blank');
    expect(mileageQuestion(c)?.title).toContain('ยังไม่ได้กรอกเลขไมล์');
  });

  it('ออกใบย้อนหลัง: เลขไมล์ต้องอยู่ระหว่างครั้งก่อนกับครั้งที่มาทีหลัง', () => {
    expect(checkMileage(140_000, prev, next).status).toBe('ok');
    const c = checkMileage(150_001, prev, next);
    expect(c.status).toBe('above');
    expect(mileageError(c)).toContain('RC6912000009');
    expect(checkMileage(150_000, prev, next).status).toBe('ok');
  });
});
