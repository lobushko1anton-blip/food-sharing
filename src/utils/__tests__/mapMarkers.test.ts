import { describe, expect, it } from 'vitest';
import { clusterMapMarkers, placeMapPopup } from '../mapMarkers';

describe('Маркери мапи', () => {
  it('об’єднує близькі маркери у групу з кількістю оголошень', () => {
    const groups = clusterMapMarkers([{id:'first',x:0,y:0},{id:'second',x:20,y:10},{id:'third',x:180,y:0}]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ids:['first','second'],x:10,y:5});
    expect(groups[1]).toMatchObject({ids:['third'],x:180,y:0});
  });
  it('точні позиції окремих маркерів не змінюються', () => {
    const result = clusterMapMarkers([{id:'a',x:19.5,y:-75.5},{id:'b',x:150,y:45}]);
    expect(result.map(group => [group.x,group.y])).toEqual([[19.5,-75.5],[150,45]]);
  });
  it('притискає інформаційну картку до меж видимої мапи', () => {
    for (const x of [-40, 0, 500, 800]) {
      const p = placeMapPopup(x, 320, 600, 560);
      expect(p.left-p.width/2).toBeGreaterThanOrEqual(12);
      expect(p.left+p.width/2).toBeLessThanOrEqual(588);
    }
    expect(placeMapPopup(200,30,600,560).below).toBe(true);
  });
});
