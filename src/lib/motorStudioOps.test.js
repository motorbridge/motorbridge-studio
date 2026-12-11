import { describe, expect, it, vi } from 'vitest';
import {
  invalidControlFields,
  mapParamStreamToHit,
  mapResponseToHit,
  probeHitMatchesTarget,
  probeMotorOp,
  zeroMotorOp,
} from './motorStudioOps';

describe('motor studio ops', () => {
  it('unwraps gateway state_once payloads before merging RobStride telemetry', () => {
    const hit = {
      vendor: 'robstride',
      model: 'rs-00',
      esc_id: 4,
      mst_id: 0xfd,
    };
    const next = mapResponseToHit(hit, {
      state: {
        vendor: 'robstride',
        has_value: true,
        status_code: 0,
        pos: -0.138,
        vel: 0.25,
        torq: 0.03,
        t_mos: 31.5,
      },
    });

    expect(next.pos).toBeCloseTo(-0.138);
    expect(next.vel).toBeCloseTo(0.25);
    expect(next.torq).toBeCloseTo(0.03);
    expect(next.t_mos).toBeCloseTo(31.5);
    expect(next.pmax).toBeCloseTo(4 * Math.PI);
    expect(next.vmax).toBe(50);
    expect(next.tmax).toBe(17);
  });

  it('maps RobStride observation params into live feedback fields', () => {
    const next = mapParamStreamToHit(
      { vendor: 'robstride', pos: 0, vel: 0, torq: 0, status_name: 'Motor' },
      {
        vendor: 'robstride',
        values: {
          run_mode: 1,
          mechPos: -0.82,
          mechVel: 0.25,
          iqf: 0.31,
          VBUS: 24.1,
          torque_fdb: 0.08,
          drv_temp: 0,
        },
      }
    );

    expect(next.pos).toBeCloseTo(-0.82);
    expect(next.vel).toBeCloseTo(0.25);
    expect(next.iqf).toBeCloseTo(0.31);
    expect(next.torq).toBeCloseTo(0.08);
    expect(next.vbus).toBeCloseTo(24.1);
    expect(next.t_mos).toBeUndefined();
    expect(next.status_name).toBe('Motor');
    expect(next.run_mode).toBe(1);
    expect(next.run_mode_name).toBe('Position');
    expect(next.feedback_source).toBe('robstride_observation_params');
  });

  it('maps Damiao param stream values into diagnostic fields without overriding feedback', () => {
    const next = mapParamStreamToHit(
      { vendor: 'damiao', pos: 0 },
      {
        vendor: 'damiao',
        values: {
          CTRL_MODE: 2,
          VBus: 24.2,
          Tpcb: 35,
          Tmtr: 32,
          p_m: 0.5,
          xout: 0.45,
          PMAX: 12.5,
          VMAX: 50,
          TMAX: 17,
        },
      }
    );

    expect(next.pos).toBe(0);
    expect(next.motor_pos).toBeCloseTo(0.5);
    expect(next.output_pos).toBeCloseTo(0.45);
    expect(next.vbus).toBeCloseTo(24.2);
    expect(next.t_mos).toBeCloseTo(35);
    expect(next.t_rotor).toBeCloseTo(32);
    expect(next.status).toBe(2);
    expect(next.pmax).toBeCloseTo(12.5);
  });

  it('flags cleared control fields before commands can be sent', () => {
    const invalid = invalidControlFields(
      {
        target: '',
        vlim: '1',
        kp: '',
        kd: 'bad',
        tau: '0',
      },
      ['target', 'vlim', 'kp', 'kd', 'tau']
    );

    expect(invalid).toEqual(['target', 'kp', 'kd']);
  });

  it('keeps RobStride probe hits scoped to the requested feedback id by default', () => {
    const target = { vendor: 'robstride', esc_id: 6, mst_id: 0xfd };

    expect(probeHitMatchesTarget({ esc_id: 6, mst_id: 0xfd }, target)).toBe(true);
    expect(probeHitMatchesTarget({ esc_id: 6, mst_id: 0xff }, target)).toBe(false);
    expect(probeHitMatchesTarget({ esc_id: 7, mst_id: 0xfd }, target)).toBe(false);
  });

  it('allows robot-arm RobStride probes to accept alternate host ids for the same device', () => {
    const target = { vendor: 'robstride', esc_id: 6, mst_id: 0xfd };

    expect(
      probeHitMatchesTarget({ esc_id: 6, mst_id: 0xff }, target, {
        acceptAnyFeedbackId: true,
      })
    ).toBe(true);
    expect(
      probeHitMatchesTarget({ esc_id: 7, mst_id: 0xff }, target, {
        acceptAnyFeedbackId: true,
      })
    ).toBe(false);
  });

  it('probeMotorOp record:false stays read-only (no phantom cards on failed probes)', async () => {
    // Arm auto-detect dual-vendor probing: the losing vendor's probe fails,
    // and with record:false the failure must not write an offline hit into
    // the cards state (the phantom-card bug).
    const setHits = vi.fn();
    const pushLog = vi.fn();
    const hit = { vendor: 'damiao', model: '4310', esc_id: 1, mst_id: 0x11 };
    const ret = await probeMotorOp({
      h: hit,
      vendors: {},
      setTargetFor: async () => {},
      sendCmd: async () => {
        throw new Error('no damiao motor at joint 1');
      },
      setHits,
      closeBusQuietly: async () => {},
      pushLog,
      options: { fastProbe: true, record: false },
    });
    expect(ret).toBe(false);
    expect(setHits).not.toHaveBeenCalled();
    expect(pushLog).toHaveBeenCalled(); // probe result still logged

    // Failure WITHOUT record:false keeps the legacy behavior: hit recorded.
    const setHits2 = vi.fn();
    const ret2 = await probeMotorOp({
      h: hit,
      vendors: {},
      setTargetFor: async () => {},
      sendCmd: async () => {
        throw new Error('no damiao motor at joint 1');
      },
      setHits: setHits2,
      closeBusQuietly: async () => {},
      pushLog: vi.fn(),
      options: { fastProbe: true },
    });
    expect(ret2).toBe(false);
    expect(setHits2).toHaveBeenCalledTimes(1);
  });

  it('zeroMotorOp sends disable before set_zero_position regardless of UI enabled state', async () => {
    // The Damiao zeroing protocol (and Huayi CiA402 preset) requires the
    // disabled state; the old flow gated on the UI `enabled` flag instead and
    // demanded "enable all first" before zero-all. Now the op itself disables
    // the motor first — no UI gate, works for a never-enabled motor.
    const hit = { vendor: 'damiao', model: '4310', esc_id: 3, mst_id: 0x11 };
    const ops = [];
    const sendCmd = vi.fn(async (op) => {
      ops.push(op);
      return { ok: true, data: { pos: 0 } };
    });
    const setControls = vi.fn((fn) => fn({}));
    const setHits = vi.fn();
    const pushLog = vi.fn();

    const ret = await zeroMotorOp({
      h: hit,
      controls: {},
      setControls,
      vendors: {},
      setTargetFor: async () => {},
      sendCmd,
      setHits,
      pushLog,
    });

    expect(ret).toBe(true);
    // Order contract: disable → set_zero_position → store_parameters.
    expect(ops).toEqual(['disable', 'set_zero_position', 'store_parameters']);
    // The UI control state must reflect the hardware state after pre-disable.
    expect(setControls).toHaveBeenCalled();
    expect(setHits).toHaveBeenCalled();
  });

  it('zeroMotorOp marks the UI control disabled after pre-disable', async () => {
    const hit = { vendor: 'robstride', model: 'rs-00', esc_id: 2, mst_id: 0xfd };
    let controlsState = {};
    const sendCmd = vi.fn(async () => ({ ok: true, data: { pos: 0.01 } }));
    const setControls = vi.fn((fn) => {
      controlsState = fn(controlsState);
    });

    const ret = await zeroMotorOp({
      h: hit,
      controls: {},
      setControls,
      vendors: {},
      setTargetFor: async () => {},
      sendCmd,
      setHits: vi.fn(),
      pushLog: vi.fn(),
    });

    expect(ret).toBe(true);
    expect(controlsState['robstride:2:253'].enabled).toBe(false);
  });
});
