export interface ControlPoint { source: [number,number,number]; target: [number,number,number]; }
export interface CalibrationResult { placement: {x:number;z:number;angle:number;elevation:number}; residuals:number[];rms:number;maxResidual:number;withinTolerance:boolean|null; }
export function calibrateModel(points: ControlPoint[], tolerance?: number): CalibrationResult;
