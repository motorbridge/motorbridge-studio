import { describe, expect, it } from 'vitest';
import {
  REBOT_ARM_JOINT_LIMITS,
  REBOT_ARM_ROBSTRIDE_JOINT_LIMITS,
  REBOT_ARM_ROBSTRIDE_DEFAULT_TEMPLATE,
  REBOT_ARM_DAMIAO_DEFAULT_TEMPLATE,
  ROBSTRIDE_TEMPLATE_PARAM_IDS,
  DAMIAO_TEMPLATE_PARAM_RIDS,
  armJointModelForProfile,
  buildDamiaoTemplateParsed,
  buildRobotArmHit,
  jointLimitsForProfile,
  normalizeRobotArmModel,
} from './robotArm';

describe('robotArm config', () => {
  it('normalizes aliases', () => {
    expect(normalizeRobotArmModel('reBot-Arm Lite')).toBe('rebot-arm-robstride');
    expect(normalizeRobotArmModel('7dof')).toBe('rebot-arm-damiao');
  });

  it('assigns per-joint motor models on the RS arm profile', () => {
    // Mixed-model arm: proximal joints 1-3 rs-06, distal 4-7 rs-00. The
    // model selects the MIT kp/kd/tau encoding basis (kp_max 5000 vs 500),
    // so a wrong assignment scales the physical gains 10x silently.
    expect(armJointModelForProfile('rebot-arm-robstride', 1)).toBe('rs-06');
    expect(armJointModelForProfile('rebot-arm-robstride', 2)).toBe('rs-06');
    expect(armJointModelForProfile('rebot-arm-robstride', 3)).toBe('rs-06');
    expect(armJointModelForProfile('rebot-arm-robstride', 4)).toBe('rs-00');
    expect(armJointModelForProfile('rebot-arm-robstride', 5)).toBe('rs-00');
    expect(armJointModelForProfile('rebot-arm-robstride', 6)).toBe('rs-00');
    expect(armJointModelForProfile('rebot-arm-robstride', 7)).toBe('rs-00');
    // no override / unknown joint -> profile default
    expect(armJointModelForProfile('rebot-arm-damiao', 3)).toBe('4310');
    expect(armJointModelForProfile('rebot-arm-robstride', 0)).toBe('rs-00');
  });

  it('builds arm hits with the per-joint model', () => {
    const j3 = buildRobotArmHit({ joint: 3, esc_id: 0x03 }, 'rebot-arm-robstride');
    expect(j3.model).toBe('rs-06');
    expect(j3.model_guess).toBe('rs-06');
    const j5 = buildRobotArmHit({ joint: 5, esc_id: 0x05 }, 'rebot-arm-robstride');
    expect(j5.model).toBe('rs-00');
    const j2 = buildRobotArmHit({ joint: 2, esc_id: 0x02 }, 'rebot-arm-damiao');
    expect(j2.model).toBe('4310');
  });

  it('contains joint limits for all joints', () => {
    for (let joint = 1; joint <= 7; joint += 1) {
      expect(REBOT_ARM_JOINT_LIMITS[joint]).toBeTruthy();
      expect(REBOT_ARM_JOINT_LIMITS[joint].min).toBeLessThanOrEqual(
        REBOT_ARM_JOINT_LIMITS[joint].max
      );
    }
  });

  it('returns model-specific limits map', () => {
    expect(jointLimitsForProfile('rebot-arm-damiao')).toBe(REBOT_ARM_JOINT_LIMITS);
    expect(jointLimitsForProfile('rebot-arm-robstride')).toBe(REBOT_ARM_ROBSTRIDE_JOINT_LIMITS);
    expect(jointLimitsForProfile('reBot-Arm Lite')).toBe(REBOT_ARM_ROBSTRIDE_JOINT_LIMITS);
  });

  it('contains RobStride default template values for all joints', () => {
    expect(Object.keys(REBOT_ARM_ROBSTRIDE_DEFAULT_TEMPLATE)).toHaveLength(7);
    // Compared numerically — the template stores string values whose form
    // ('5' vs '5.0') is not meaningful.
    const expectNum = (joint, expected) => {
      const tpl = REBOT_ARM_ROBSTRIDE_DEFAULT_TEMPLATE[joint];
      for (const [field, value] of Object.entries(expected)) {
        expect(Number(tpl[field])).toBeCloseTo(value, 5);
      }
    };
    expectNum(1, { curKp: 0.17, locKp: 13, spdKp: 12, accRad: 12, velMax: 1 });
    expectNum(2, { curKp: 0.08, locKp: 17, spdKp: 13.5, accRad: 1.5, velMax: 0.4 });
    expectNum(7, { curKp: 0.125, locKp: 10, spdKp: 5, accRad: 20, velMax: 1 });
  });

  it('covers the 22 tuning params (no MIT target references) for every RobStride joint', () => {
    const fields = Object.keys(ROBSTRIDE_TEMPLATE_PARAM_IDS);
    expect(fields).toHaveLength(22);
    expect(fields).not.toContain('iqRef');
    expect(fields).not.toContain('spdRef');
    expect(fields).not.toContain('locRef');
    for (let joint = 1; joint <= 7; joint += 1) {
      const tpl = REBOT_ARM_ROBSTRIDE_DEFAULT_TEMPLATE[joint];
      expect(tpl).toBeTruthy();
      expect(tpl).not.toHaveProperty('iqRef');
      expect(tpl).not.toHaveProperty('spdRef');
      expect(tpl).not.toHaveProperty('locRef');
      // Every template field has a numeric value.
      for (const field of fields) {
        expect(tpl[field]).toBeDefined();
        expect(Number(tpl[field])).not.toBeNaN();
      }
    }
  });

  it('maps all 21 writable non-identity DM template params and excludes identity', () => {
    const rids = Object.values(DAMIAO_TEMPLATE_PARAM_RIDS);
    expect(rids).toHaveLength(21);
    // All writable non-identity rids (core + limits + advanced) are present.
    for (const rid of [
      10, 24, 25, 26, 27, 28, 0, 2, 3, 6, 21, 22, 23, 4, 5, 29, 30, 31, 32, 33, 34,
    ]) {
      expect(rids).toContain(rid);
    }
    // Identity params (mstId/escId/timeout/canBr) must not be in the template.
    for (const rid of [7, 8, 9, 35]) {
      expect(rids).not.toContain(rid);
    }
  });

  it('builds a DM template parsed plan that carries ctrlMode for every joint', () => {
    const parsed = buildDamiaoTemplateParsed(REBOT_ARM_DAMIAO_DEFAULT_TEMPLATE);
    expect(parsed.joints).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const rids = parsed.rows.map((r) => r.rid);
    expect(rids).toContain(10); // ctrlMode
    expect(rids).toContain(24); // currentBw
    expect(rids).toHaveLength(21); // full writable non-identity snapshot
    // Identity params never reach the parsed plan.
    expect(rids).not.toContain(7);
    expect(rids).not.toContain(8);
    expect(rids).not.toContain(9);
    expect(rids).not.toContain(35);
    const ctrl = parsed.rows.find((r) => r.rid === 10);
    expect(ctrl.values[1]).toBe(2); // ctrlMode defaults to 2 (pos_vel)
    expect(ctrl.values[7]).toBe(2);
  });
});
