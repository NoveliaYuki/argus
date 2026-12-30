package pics

import (
	"image"
	"image/color"
	"math"
)

// Key says how a solid key colour (the green of a green screen) is taken
// out of a frame.
type Key struct {
	// Color is the key colour (default #00FF00).
	Color color.NRGBA
	// Tolerance is how near the key's chroma a pixel may be and still be
	// fully transparent (0 to 1 of the largest chroma distance; default
	// 0.2).
	Tolerance float64
	// Softness is the width of the soft edge beyond Tolerance, in the same
	// unit (default 0.2): pixels between the two become partly transparent.
	Softness float64
}

// DefaultKey is the green of a green screen with the default edge.
func DefaultKey() Key {
	return Key{Color: color.NRGBA{0, 255, 0, 255}, Tolerance: 0.2, Softness: 0.2}
}

// chroma returns the Cb and Cr of a colour (BT.601, centred on 0), the
// colour's hue and saturation apart from its brightness: keying on them
// keeps the shaded parts of a picture and removes the lit and shadowed
// parts of the key.
func chroma(r, g, b float64) (cb, cr float64) {
	cb = -0.168736*r - 0.331264*g + 0.5*b
	cr = 0.5*r - 0.418688*g - 0.081312*b
	return
}

// maxChroma is about the largest distance between two chromas.
const maxChroma = 255.0

func smoothstep(lo, hi, x float64) float64 {
	if hi <= lo {
		if x >= hi {
			return 1
		}
		return 0
	}
	t := (x - lo) / (hi - lo)
	switch {
	case t <= 0:
		return 0
	case t >= 1:
		return 1
	}
	return t * t * (3 - 2*t)
}

// RemoveKey returns a copy of src (as straight alpha) with the key colour
// made transparent. A pixel's distance from the key in chroma decides its
// alpha through a soft edge; the pixels of the edge, which are a mix of
// picture and key, are un-mixed (the key's share is taken out of their
// colour), and in the picture itself a green (or other single-channel)
// key's spill is limited: the key's channel may not exceed the strongest
// other channel. Pixels that were already transparent stay so.
func RemoveKey(src image.Image, k Key) *image.NRGBA {
	if k.Tolerance <= 0 && k.Softness <= 0 {
		d := DefaultKey()
		k.Tolerance, k.Softness = d.Tolerance, d.Softness
	}
	b := src.Bounds()
	out := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	kr, kg, kb := float64(k.Color.R), float64(k.Color.G), float64(k.Color.B)
	kcb, kcr := chroma(kr, kg, kb)
	keyCh := spillChannel(kr, kg, kb)
	lowD, highD := k.Tolerance*maxChroma, (k.Tolerance+k.Softness)*maxChroma
	for y := 0; y < b.Dy(); y++ {
		for x := 0; x < b.Dx(); x++ {
			c := color.NRGBAModel.Convert(src.At(b.Min.X+x, b.Min.Y+y)).(color.NRGBA)
			if c.A == 0 {
				continue
			}
			r, g, bl := float64(c.R), float64(c.G), float64(c.B)
			cb, cr := chroma(r, g, bl)
			d := math.Hypot(cb-kcb, cr-kcr)
			a := smoothstep(lowD, highD, d)
			if a <= 0 {
				continue
			}
			if a < 1 {
				// c = a*F + (1-a)*K, so F = (c - (1-a)K) / a.
				r = clamp255((r - (1-a)*kr) / a)
				g = clamp255((g - (1-a)*kg) / a)
				bl = clamp255((bl - (1-a)*kb) / a)
			}
			if keyCh >= 0 {
				r, g, bl = limitSpill(r, g, bl, keyCh)
			}
			out.SetNRGBA(x, y, color.NRGBA{uint8(r + 0.5), uint8(g + 0.5), uint8(bl + 0.5), uint8(a*float64(c.A) + 0.5)})
		}
	}
	return out
}

// spillChannel is the key's dominant channel (0 to 2), for spill, when it is
// clearly one, else -1.
func spillChannel(r, g, b float64) int {
	hi, lo := math.Max(r, math.Max(g, b)), math.Min(r, math.Min(g, b))
	switch {
	case hi-lo <= 100:
		return -1
	case g >= r && g >= b:
		return 1
	case r >= g && r >= b:
		return 0
	}
	return 2
}

// limitSpill holds the channel keyCh (0 to 2) to the strongest other one.
func limitSpill(r, g, b float64, keyCh int) (float64, float64, float64) {
	ch := [3]float64{r, g, b}
	other := 0.0
	for i, v := range ch {
		if i != keyCh && v > other {
			other = v
		}
	}
	if ch[keyCh] > other { //nolint:gosec // keyCh is 0, 1 or 2 here
		ch[keyCh] = other //nolint:gosec // keyCh is 0, 1 or 2 here
	}
	return ch[0], ch[1], ch[2]
}

func clamp255(v float64) float64 {
	switch {
	case v < 0:
		return 0
	case v > 255:
		return 255
	}
	return v
}

// Bounds returns the smallest rectangle holding every pixel of img whose
// alpha is above minAlpha, and false when there is none.
func Bounds(img *image.NRGBA, minAlpha uint8) (image.Rectangle, bool) {
	b := img.Bounds()
	r := image.Rectangle{Min: b.Max, Max: b.Min}
	found := false
	for y := b.Min.Y; y < b.Max.Y; y++ {
		row := img.Pix[(y-b.Min.Y)*img.Stride : (y-b.Min.Y)*img.Stride+4*b.Dx()]
		for x := 0; x < b.Dx(); x++ {
			if row[4*x+3] > minAlpha {
				found = true
				px := b.Min.X + x
				if px < r.Min.X {
					r.Min.X = px
				}
				if px+1 > r.Max.X {
					r.Max.X = px + 1
				}
				if y < r.Min.Y {
					r.Min.Y = y
				}
				if y+1 > r.Max.Y {
					r.Max.Y = y + 1
				}
			}
		}
	}
	return r, found
}

// Union returns the smallest rectangle holding both.
func Union(a, b image.Rectangle) image.Rectangle {
	if a.Empty() {
		return b
	}
	if b.Empty() {
		return a
	}
	return a.Union(b)
}

// Resize scales the part r of src to w by h pixels by averaging the source
// pixels each new pixel covers, in premultiplied alpha (so a soft edge
// never gets a dark or light fringe).
func Resize(src *image.NRGBA, r image.Rectangle, w, h int) *image.NRGBA {
	out := image.NewNRGBA(image.Rect(0, 0, w, h))
	sx := float64(r.Dx()) / float64(w)
	sy := float64(r.Dy()) / float64(h)
	for y := 0; y < h; y++ {
		y0, y1 := float64(r.Min.Y)+float64(y)*sy, float64(r.Min.Y)+float64(y+1)*sy
		for x := 0; x < w; x++ {
			x0, x1 := float64(r.Min.X)+float64(x)*sx, float64(r.Min.X)+float64(x+1)*sx
			var pr, pg, pb, pa, wsum float64
			for yy := int(math.Floor(y0)); yy < int(math.Ceil(y1)); yy++ {
				wy := math.Min(y1, float64(yy+1)) - math.Max(y0, float64(yy))
				for xx := int(math.Floor(x0)); xx < int(math.Ceil(x1)); xx++ {
					wx := math.Min(x1, float64(xx+1)) - math.Max(x0, float64(xx))
					wt := wx * wy
					wsum += wt
					if !(image.Point{xx, yy}).In(src.Bounds()) {
						continue
					}
					i := src.PixOffset(xx, yy)
					a := float64(src.Pix[i+3]) / 255
					pr += wt * a * float64(src.Pix[i])
					pg += wt * a * float64(src.Pix[i+1])
					pb += wt * a * float64(src.Pix[i+2])
					pa += wt * a
				}
			}
			if wsum == 0 || pa <= 0 {
				continue
			}
			o := out.PixOffset(x, y)
			out.Pix[o] = uint8(clamp255(pr/pa) + 0.5)
			out.Pix[o+1] = uint8(clamp255(pg/pa) + 0.5)
			out.Pix[o+2] = uint8(clamp255(pb/pa) + 0.5)
			out.Pix[o+3] = uint8(clamp255(pa/wsum*255) + 0.5)
		}
	}
	return out
}
