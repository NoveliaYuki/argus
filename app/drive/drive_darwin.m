//go:build drive

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <QuartzCore/QuartzCore.h>
#import <objc/message.h>
#import <objc/runtime.h>
#include <dlfcn.h>
#include "drive_darwin.h"
#include "_cgo_export.h"

static WKWebView *findWebView(NSView *view) {
	if ([view isKindOfClass:[WKWebView class]]) {
		return (WKWebView *)view;
	}
	for (NSView *sub in view.subviews) {
		WKWebView *found = findWebView(sub);
		if (found) {
			return found;
		}
	}
	return nil;
}

static void onMain(void (^block)(void)) {
	if ([NSThread isMainThread]) {
		block();
	} else {
		dispatch_sync(dispatch_get_main_queue(), block);
	}
}

static int callPid(id object, NSString *name) {
	SEL sel = NSSelectorFromString(name);
	if (![object respondsToSelector:sel]) {
		return -1;
	}
	return ((pid_t(*)(id, SEL))objc_msgSend)(object, sel);
}

static NSRect keepFrame(id self, SEL _cmd, NSRect frame, NSScreen *screen) {
	return frame;
}

// The drags of the window the app asked AppKit for are counted and go no
// further: the window server would move the window with the person's pointer.
static int asked;

static void countDrag(id self, SEL _cmd, NSEvent *event) {
	asked++;
}

int driveDrags(void) {
	__block int n = 0;
	onMain(^{
		n = asked;
		asked = 0;
	});
	return n;
}

// A double-click on a drag area makes MyGo zoom or minimise the window, as the
// person's settings say. An unseen window does neither: zooming would put it on
// a screen, and minimising would put it in the Dock. The requests are counted;
// with the guard off, for steps that show that there are none, they act too,
// and a window that then has a screen ends the run.
static int zooms;
static BOOL zoomsAct;
static SEL zoomNames[4];
static IMP zoomWas[4];

static void askedZoom(id self, SEL _cmd, id sender) {
	zooms++;
	for (int i = 0; zoomsAct && i < 4; i++) {
		if (sel_isEqual(_cmd, zoomNames[i])) {
			((void (*)(id, SEL, id))zoomWas[i])(self, _cmd, sender);
		}
	}
}

void driveZoomGuard(int on) {
	onMain(^{
		zoomsAct = !on;
	});
}

int driveZooms(void) {
	__block int n = 0;
	onMain(^{
		n = zooms;
		zooms = 0;
	});
	return n;
}

void *driveWindow(uintptr_t handle) {
	return (void *)handle;
}

void driveUnseen(void *win) {
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		window.alphaValue = 0;
		window.ignoresMouseEvents = YES;
		window.hasShadow = NO;
		SEL drag = @selector(performWindowDragWithEvent:);
		class_replaceMethod(object_getClass(window), drag, (IMP)countDrag,
			method_getTypeEncoding(class_getInstanceMethod([NSWindow class], drag)));
		SEL keep[] = {@selector(performZoom:), @selector(zoom:), @selector(performMiniaturize:), @selector(miniaturize:)};
		for (int i = 0; i < 4; i++) {
			zoomNames[i] = keep[i];
			zoomWas[i] = class_getMethodImplementation(object_getClass(window), keep[i]);
			class_replaceMethod(object_getClass(window), keep[i], (IMP)askedZoom,
				method_getTypeEncoding(class_getInstanceMethod([NSWindow class], keep[i])));
		}
		// AppKit otherwise pulls a titled window back until part of it is on
		// a screen.
		SEL constrain = @selector(constrainFrameRect:toScreen:);
		class_replaceMethod(object_getClass(window), constrain, (IMP)keepFrame,
			method_getTypeEncoding(class_getInstanceMethod([NSWindow class], constrain)));
	});
}

// Element full screen gives a page a window of its own on a real screen, which
// no guard on the app's window sees. MyGo turns it on for every web view; with
// it off again WebKit refuses the request in the page and never asks the system.
// 1 only when the preferences say off afterwards; nil preferences (no web view
// found) and a system that cannot be told are 0.
int driveRefuseFullScreen(void *preferences) {
	id prefs = (id)preferences;
	if (![prefs respondsToSelector:@selector(setElementFullscreenEnabled:)]) {
		return 0;
	}
	((WKPreferences *)prefs).elementFullscreenEnabled = NO;
	return !((WKPreferences *)prefs).elementFullscreenEnabled;
}

// The preferences of the window's web view, or nil. Main thread only.
void *drivePreferences(void *win) {
	return findWebView(((NSWindow *)win).contentView).configuration.preferences;
}

// For the test: preferences with element full screen on, as MyGo sets them,
// and what they say now.
void *driveStandInPreferences(void) {
	WKPreferences *prefs = [[WKPreferences alloc] init];
	prefs.elementFullscreenEnabled = YES;
	return prefs;
}

int driveFullScreenAllowed(void *preferences) {
	return ((WKPreferences *)preferences).elementFullscreenEnabled;
}

int driveOnAScreen(void *win) {
	__block int on = 0;
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		on = window.screen != nil;
		for (NSScreen *screen in NSScreen.screens) {
			if (NSIntersectsRect(screen.frame, window.frame)) {
				on = 1;
			}
		}
	});
	return on;
}

// Every way a window comes to a screen is told as it happens: it moves or
// changes size, takes another screen, is uncovered, or the screens change.
void driveObserve(void *win) {
	NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
	void (^look)(NSNotification *) = ^(NSNotification *note) {
		driveLook();
	};
	for (NSNotificationName name in @[ NSWindowDidMoveNotification, NSWindowDidResizeNotification,
			 NSWindowDidChangeScreenNotification, NSWindowDidChangeOcclusionStateNotification ]) {
		[center addObserverForName:name object:(id)win queue:nil usingBlock:look];
	}
	[center addObserverForName:NSApplicationDidChangeScreenParametersNotification object:nil queue:nil usingBlock:look];
}

static void displaysChange(CGDirectDisplayID display, CGDisplayChangeSummaryFlags flags, void *info) {
	onMain(^{
		driveDisplays();
	});
}

void driveWatch(void *win) {
	onMain(^{
		driveObserve(win);
		CGDisplayRegisterReconfigurationCallback(displaysChange, NULL);
	});
}

void *driveStandIn(void) {
	return [[NSObject alloc] init];
}

void driveTell(void *win, const char *name) {
	[NSNotificationCenter.defaultCenter postNotificationName:[NSString stringWithUTF8String:name] object:(id)win];
}

// A page is drawn only in a window that is ordered in, so the window is, behind
// every other one, fully clear and outside every screen. Nothing is said to it
// that is not so. Should it have a screen all the same, it is ordered out at
// once and the answer is no, as when what keeps it unseen is not in place.
int drivePlace(void *win) {
	__block int placed = 0;
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		SEL constrain = @selector(constrainFrameRect:toScreen:);
		if (window.alphaValue != 0 || !window.ignoresMouseEvents ||
			class_getMethodImplementation(object_getClass(window), constrain) != (IMP)keepFrame) {
			return;
		}
		[window setFrameOrigin:NSMakePoint(-30000, -30000)];
		[window orderBack:nil];
		[window setFrameOrigin:NSMakePoint(-30000, -30000)];
		if (driveOnAScreen(win)) {
			[window orderOut:nil];
			return;
		}
		placed = 1;
	});
	return placed;
}

static BOOL touchesAScreen(NSRect frame) {
	for (NSScreen *screen in NSScreen.screens) {
		if (NSIntersectsRect(screen.frame, frame)) {
			return YES;
		}
	}
	return NO;
}

static NSRect leftAt;

int driveLeave(void *win) {
	__block int left = 0;
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		if (!window.isVisible) {
			return;
		}
		leftAt = window.frame;
		[window orderOut:nil];
		left = 1;
	});
	return left;
}

int driveReturn(void *win) {
	__block int back = 0;
	onMain(^{
		NSRect to = leftAt;
		if (touchesAScreen(to)) {
			to.origin = NSMakePoint(-30000, -30000);
		}
		[(NSWindow *)win setFrame:to display:NO];
		back = driveBack(win);
	});
	return back;
}

// The frame of a window that was ordered out stays outside every screen.
int driveBack(void *win) {
	__block int back = 0;
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		[window orderBack:nil];
		if (driveOnAScreen(win)) {
			[window orderOut:nil];
			return;
		}
		back = 1;
	});
	return back;
}

// Hidden: the web view is hidden in its window, so the page is told it is
// hidden, as it is when its window is closed away, covered or minimised.
void driveHidden(void *win, int hidden) {
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		findWebView(window.contentView).hidden = hidden ? YES : NO;
	});
}

void driveReopen(void) {
	onMain(^{
		[NSApp.delegate applicationShouldHandleReopen:NSApp hasVisibleWindows:NO];
	});
}

void driveClose(void *win) {
	onMain(^{
		[(NSWindow *)win performClose:nil];
	});
}

int driveShown(void *win) {
	__block BOOL shown = NO;
	onMain(^{
		shown = ((NSWindow *)win).isVisible;
	});
	return shown;
}

char *driveReport(void *win) {
	__block char *out = NULL;
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = findWebView(window.contentView);
		BOOL onAScreen = NO;
		NSMutableString *screens = [NSMutableString string];
		for (NSScreen *screen in NSScreen.screens) {
			[screens appendFormat:@" %@", NSStringFromRect(screen.frame)];
			if (NSIntersectsRect(screen.frame, window.frame)) {
				onAScreen = YES;
			}
		}
		NSString *s = [NSString stringWithFormat:
			@"window=%@ web=%@ screens=[%@ ] onAScreen=%d visible=%d key=%d appActive=%d policy=%ld alpha=%.1f frontmost=%@",
			NSStringFromRect(window.frame), NSStringFromRect(web.bounds), screens, onAScreen,
			window.isVisible, window.isKeyWindow, NSApp.isActive, (long)NSApp.activationPolicy,
			window.alphaValue, NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier];
		NSButton *zoom = [window standardWindowButton:NSWindowZoomButton];
		if (zoom) {
			NSRect b = [zoom convertRect:zoom.bounds toView:nil];
			s = [s stringByAppendingFormat:@" windowButtonsEndAt=%.0f,%.0fFromTop", NSMaxX(b), window.frame.size.height - NSMinY(b)];
		}
		out = strdup(s.UTF8String);
	});
	return out;
}

void driveEval(void *win, const char *body, int call) {
	NSString *source = [[NSString alloc] initWithUTF8String:body];
	dispatch_async(dispatch_get_main_queue(), ^{
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = findWebView(window.contentView);
		[web callAsyncJavaScript:source arguments:@{} inFrame:nil inContentWorld:WKContentWorld.pageWorld
			completionHandler:^(id result, NSError *error) {
				if (error) {
					NSString *message = error.userInfo[@"WKJavaScriptExceptionMessage"] ?: error.localizedDescription;
					driveDone(call, NULL, (char *)message.UTF8String);
					return;
				}
				NSString *json = @"null";
				if (result) {
					NSData *data = [NSJSONSerialization dataWithJSONObject:result
						options:NSJSONWritingFragmentsAllowed | NSJSONWritingSortedKeys error:nil];
					if (data) {
						json = [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] autorelease];
					}
				}
				driveDone(call, (char *)json.UTF8String, NULL);
			}];
		[source release];
	});
}

void driveShot(void *win, const char *path, int call) {
	NSString *file = [[NSString alloc] initWithUTF8String:path];
	dispatch_async(dispatch_get_main_queue(), ^{
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = findWebView(window.contentView);
		[web takeSnapshotWithConfiguration:nil completionHandler:^(NSImage *image, NSError *error) {
			if (!image) {
				driveDone(call, NULL, (char *)(error.localizedDescription ?: @"no picture").UTF8String);
				return;
			}
			CGImageRef cg = [image CGImageForProposedRect:NULL context:nil hints:nil];
			NSBitmapImageRep *rep = [[[NSBitmapImageRep alloc] initWithCGImage:cg] autorelease];
			NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
			BOOL ok = [png writeToFile:file atomically:YES];
			NSString *size = [NSString stringWithFormat:@"\"%ldx%ld\"", (long)rep.pixelsWide, (long)rep.pixelsHigh];
			driveDone(call, ok ? (char *)size.UTF8String : NULL, ok ? NULL : (char *)"cannot write");
			[file release];
		}];
	});
}

// Each layer, those above it first: its place in the web view, how much it is
// enlarged there, and the pixels it holds for a point of its own (contentsScale).
static void walkLayers(CALayer *layer, CALayer *root, int above, NSMutableArray *out) {
	CGPoint o = [layer convertPoint:CGPointZero toLayer:root];
	CGPoint x = [layer convertPoint:CGPointMake(100, 0) toLayer:root];
	CGPoint y = [layer convertPoint:CGPointMake(0, 100) toLayer:root];
	CGRect at = [layer convertRect:layer.bounds toLayer:root];
	int me = (int)out.count;
	[out addObject:@{
		@"name": layer.name ?: @"", @"above": @(above), @"drawn": @(layer.contents != nil), @"hidden": @(layer.hidden),
		@"at": @[ @(at.origin.x), @(at.origin.y), @(at.size.width), @(at.size.height) ],
		@"scale": @(MAX(hypot(x.x - o.x, x.y - o.y), hypot(y.x - o.x, y.y - o.y)) / 100), @"holds": @(layer.contentsScale),
	}];
	for (CALayer *sub in layer.sublayers) {
		walkLayers(sub, root, me, out);
	}
}

char *driveLayers(void *win) {
	__block char *out = NULL;
	onMain(^{
		WKWebView *web = findWebView(((NSWindow *)win).contentView);
		NSMutableArray *all = [NSMutableArray array];
		walkLayers(web.layer, web.layer, -1, all);
		NSData *data = [NSJSONSerialization dataWithJSONObject:all options:NSJSONWritingSortedKeys error:nil];
		out = strndup(data.bytes, data.length);
	});
	return out;
}

int driveDensity(void *win, double density) {
	__block int set = 0;
	onMain(^{
		WKWebView *web = findWebView(((NSWindow *)win).contentView);
		SEL sel = NSSelectorFromString(@"_setOverrideDeviceScaleFactor:");
		if ([web respondsToSelector:sel]) {
			((void (*)(id, SEL, CGFloat))objc_msgSend)(web, sel, density);
			set = 1;
		}
	});
	return set;
}

void driveLoad(void *win, const char *address) {
	NSString *to = [NSString stringWithUTF8String:address];
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = findWebView(window.contentView);
		NSURL *url = [NSURL URLWithString:to];
		if (url.isFileURL) {
			[web loadFileURL:url allowingReadAccessToURL:url];
		} else {
			[web loadRequest:[NSURLRequest requestWithURL:url]];
		}
	});
}

// x and y are CSS pixels from the top left of the page. The events go to the
// web view itself: no window is made key and the pointer does not move. Two
// clicks are a double-click.
void driveClick(void *win, double x, double y, int clicks) {
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = findWebView(window.contentView);
		NSPoint in = NSMakePoint(x, web.isFlipped ? y : web.bounds.size.height - y);
		NSPoint at = [web convertPoint:in toView:nil];
		for (int n = 0; n <= clicks; n++) {
			NSEventType types[] = {NSEventTypeMouseMoved, NSEventTypeLeftMouseDown, NSEventTypeLeftMouseUp};
			for (int i = n == 0 ? 0 : 1; i < (n == 0 ? 1 : 3); i++) {
				NSEvent *event = [NSEvent mouseEventWithType:types[i] location:at modifierFlags:0
					timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
					context:nil eventNumber:0 clickCount:n pressure:i == 1 ? 1 : 0];
				if (i == 0) {
					[web mouseMoved:event];
				} else if (i == 1) {
					[web mouseDown:event];
				} else {
					[web mouseUp:event];
				}
			}
		}
	});
}

// The point of the page, in the window's coordinates.
static NSPoint inWindow(WKWebView *web, double x, double y) {
	NSPoint in = NSMakePoint(x, web.isFlipped ? y : web.bounds.size.height - y);
	return [web convertPoint:in toView:nil];
}

static NSEvent *mouseAt(NSWindow *window, NSEventType type, NSPoint at, int down) {
	return [NSEvent mouseEventWithType:type location:at modifierFlags:0
		timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
		context:nil eventNumber:0 clickCount:down pressure:down ? 1 : 0];
}

// An event built from a CGEvent has no window: its location in the window is
// its place on the first screen, so the CGEvent is put there.
static NSEvent *fromCG(CGEventRef cg, NSPoint at) {
	CGEventSetLocation(cg, CGPointMake(at.x, NSScreen.screens[0].frame.size.height - at.y));
	CGEventSetTimestamp(cg, clock_gettime_nsec_np(CLOCK_UPTIME_RAW));
	NSEvent *event = [NSEvent eventWithCGEvent:cg];
	CFRelease(cg);
	return event;
}

// Sends one event of the gesture each 16 ms on the main queue, which is free
// to draw in between. The call returns at once.
static void paced(int steps, void (^send)(int)) {
	void (^block)(int) = [send copy];
	for (int i = 0; i <= steps; i++) {
		dispatch_after(dispatch_time(DISPATCH_TIME_NOW, i * 16 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
			block(i);
		});
	}
	[block release];
}

static BOOL sayKey(id self, SEL _cmd) {
	return YES;
}

// The window says that it is key, or stops saying so, and tells WebKit, as when
// a window comes to the front or leaves it. No window is made key and no focus is
// taken. What the class answered before is kept once, for everyone who asks here.
static void setKey(NSWindow *window, BOOL on) {
	static IMP before = NULL;
	SEL sel = @selector(isKeyWindow);
	Class class = object_getClass(window);
	if (!before) {
		before = method_getImplementation(class_getInstanceMethod(class, sel));
	}
	class_replaceMethod(class, sel, on ? (IMP)sayKey : before,
		method_getTypeEncoding(class_getInstanceMethod([NSWindow class], sel)));
	[NSNotificationCenter.defaultCenter postNotificationName:on ? NSWindowDidBecomeKeyNotification : NSWindowDidResignKeyNotification
		object:window];
}

// Whether a scenario has the window say that it is key, and how many pointer
// moves need it to.
static BOOL keyAsked;
static int keyMoves;

// A page in a window that is not key takes no hover. For as long as a pointer
// move lasts the window says that it is key and WebKit asks again.
static void pretendKey(NSWindow *window) {
	setKey(window, YES);
	keyMoves++;
	dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
		if (--keyMoves == 0 && !keyAsked) {
			setKey(window, NO);
		}
	});
}

// The window says that it is key until it is told to stop.
void driveKey(void *win, int on) {
	onMain(^{
		keyAsked = on != 0;
		setKey((NSWindow *)win, keyAsked);
	});
}

// The key view loop hands the window's keyboard on, as AppKit does on its own
// when it puts a window up that has no first responder. The window loses what
// had the keyboard first.
int driveKeyView(void *win) {
	__block int took = 0;
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		[window makeFirstResponder:nil];
		[window selectNextKeyView:nil];
		took = [window.firstResponder isKindOfClass:[WKWebView class]];
	});
	return took;
}

// The web view takes the keyboard by name, not through the key view loop.
void driveFocusWeb(void *win) {
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		[window makeFirstResponder:findWebView(window.contentView)];
	});
}

char *driveResponder(void *win) {
	__block char *out = NULL;
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		out = strdup(NSStringFromClass(window.firstResponder.class).UTF8String);
	});
	return out;
}

// A key pressed and let go, sent to the web view itself.
void driveType(void *win, int code, int character, int modifiers) {
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = findWebView(window.contentView);
		unichar c = (unichar)character;
		NSString *s = [NSString stringWithCharacters:&c length:1];
		for (int i = 0; i < 2; i++) {
			NSEvent *event = [NSEvent keyEventWithType:i ? NSEventTypeKeyUp : NSEventTypeKeyDown location:NSZeroPoint
				modifierFlags:(NSEventModifierFlags)modifiers timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber
				context:nil characters:s charactersIgnoringModifiers:s isARepeat:NO keyCode:(unsigned short)code];
			if (i) {
				[web keyUp:event];
			} else if (!(modifiers & NSEventModifierFlagCommand)) {
				[web keyDown:event];
			} else if (![window performKeyEquivalent:event]) {
				// A command's key, the way AppKit offers it: to the window's
				// views, then to the menus. WebKit takes it and hands it on to
				// the menus itself when the page leaves it.
				[NSApp.mainMenu performKeyEquivalent:event];
			}
		}
	});
}

static NSUInteger sayHeld(id self, SEL _cmd) {
	return 1;
}

// WebKit asks the hardware which buttons are down, so a drag made here would
// reach the page with none. While it lasts, the answer is the left one.
static void holdButton(BOOL held) {
	static IMP before = NULL;
	Class meta = object_getClass([NSEvent class]);
	SEL sel = @selector(pressedMouseButtons);
	const char *types = method_getTypeEncoding(class_getClassMethod([NSEvent class], sel));
	if (!before) {
		before = method_getImplementation(class_getClassMethod([NSEvent class], sel));
	}
	class_replaceMethod(meta, sel, held ? (IMP)sayHeld : before, types);
}

static WKWebView *webOf(void *win) {
	return findWebView(((NSWindow *)win).contentView);
}

// One half of a press: the button goes down (with the pointer's move there) or
// up. held: a button is down while this is sent, as when a second press is made
// before a busy app has come to the release of the first.
void driveButton(void *win, double x, double y, int down, int held) {
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = webOf(win);
		NSPoint at = inWindow(web, x, y);
		if (held) {
			holdButton(YES);
		}
		if (down) {
			[web mouseMoved:mouseAt(window, NSEventTypeMouseMoved, at, 0)];
			[web mouseDown:mouseAt(window, NSEventTypeLeftMouseDown, at, 1)];
		} else {
			[web mouseUp:mouseAt(window, NSEventTypeLeftMouseUp, at, 1)];
		}
		if (held) {
			holdButton(NO);
		}
	});
}

// The pointer moves from one point to another, a button held when drag is set.
void drivePointer(void *win, double x1, double y1, double x2, double y2, int steps, int drag) {
	if (!drag) {
		onMain(^{
			pretendKey((NSWindow *)win);
		});
	}
	paced(steps, ^(int i) {
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = webOf(win);
		double f = steps ? (double)i / steps : 1;
		NSPoint at = inWindow(web, x1 + (x2 - x1) * f, y1 + (y2 - y1) * f);
		if (!drag) {
			// A window that is not key gets no hover from mouseMoved:, so
			// WebKit's own entry for tests is used where it is there.
			NSEvent *event = mouseAt(window, NSEventTypeMouseMoved, at, 0);
			SEL simulate = NSSelectorFromString(@"_simulateMouseMove:");
			if ([web respondsToSelector:simulate]) {
				((void (*)(id, SEL, NSEvent *))objc_msgSend)(web, simulate, event);
			} else {
				[web mouseMoved:event];
			}
		} else if (i == 0) {
			holdButton(YES);
			[web mouseDown:mouseAt(window, NSEventTypeLeftMouseDown, at, 1)];
		} else {
			[web mouseDragged:mouseAt(window, NSEventTypeLeftMouseDragged, at, 1)];
			if (i == steps) {
				holdButton(NO);
				[web mouseUp:mouseAt(window, NSEventTypeLeftMouseUp, at, 1)];
			}
		}
	});
}

// A scroll of dx, dy pixels with no key held. An event made with no source says
// which keys are down on the Mac's own keyboard, and with Shift or Alt the page
// scrolls sideways what was sent downwards.
static CGEventRef scrollOf(int dx, int dy) {
	CGEventRef cg = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, dy, dx);
	CGEventSetFlags(cg, 0);
	return cg;
}

// A scroll of dx, dy pixels at each step, as a trackpad or wheel sends it.
void driveWheel(void *win, double x, double y, int dx, int dy, int steps) {
	paced(steps - 1, ^(int i) {
		WKWebView *web = webOf(win);
		[web scrollWheel:fromCG(scrollOf(dx, dy), inWindow(web, x, y))];
	});
}

// What runs on of a flick is a tenth less at each step, until under 2 pixels.
static int runOn(int d, int n) {
	double v = d;
	while (n-- > 0) {
		v *= 0.9;
	}
	return (int)v;
}

// Two fingers that flick: `steps` steps of dx, dy under the fingers, then the
// run-out the system makes once they have lifted, each with its phase.
void driveFlick(void *win, double x, double y, int dx, int dy, int steps) {
	int run = 0;
	while (abs(runOn(dx, run)) + abs(runOn(dy, run)) >= 2) {
		run++;
	}
	int lifted = steps, end = steps + 1 + run;
	paced(end, ^(int i) {
		WKWebView *web = webOf(win);
		BOOL on = i > lifted && i < end;
		int sx = i < lifted ? dx : on ? runOn(dx, i - lifted - 1) : 0;
		int sy = i < lifted ? dy : on ? runOn(dy, i - lifted - 1) : 0;
		CGEventRef cg = scrollOf(sx, sy);
		CGEventSetIntegerValueField(cg, kCGScrollWheelEventIsContinuous, 1);
		if (i <= lifted) {
			CGEventSetIntegerValueField(cg, kCGScrollWheelEventScrollPhase,
				i == 0 ? kCGScrollPhaseBegan : i == lifted ? kCGScrollPhaseEnded : kCGScrollPhaseChanged);
		} else {
			CGEventSetIntegerValueField(cg, kCGScrollWheelEventMomentumPhase,
				i == lifted + 1 ? kCGMomentumScrollPhaseBegin : i == end ? kCGMomentumScrollPhaseEnd : kCGMomentumScrollPhaseContinue);
		}
		[web scrollWheel:fromCG(cg, inWindow(web, x, y))];
	});
}

// A pinch of the trackpad: the magnification of each step. There is no public
// constructor, so the gesture fields of a CGEvent are set by number.
void drivePinch(void *win, double x, double y, double each, int steps) {
	paced(steps + 1, ^(int i) {
		WKWebView *web = webOf(win);
		CGEventRef cg = CGEventCreate(NULL);
		CGEventSetType(cg, (CGEventType)29);
		CGEventSetIntegerValueField(cg, (CGEventField)110, 8); // zoom
		CGEventSetDoubleValueField(cg, (CGEventField)113, i == 0 || i == steps + 1 ? 0 : each);
		CGEventSetIntegerValueField(cg, (CGEventField)132, i == 0 ? 1 : i == steps + 1 ? 4 : 2); // phase
		NSEvent *event = fromCG(cg, inWindow(web, x, y));
		if (event.type == NSEventTypeMagnify) {
			[web magnifyWithEvent:event];
		}
	});
}

static BOOL chooseItem(NSMenu *menu, NSString *title) {
	for (NSInteger i = 0; i < menu.numberOfItems; i++) {
		NSMenuItem *item = [menu itemAtIndex:i];
		if (item.submenu) {
			if (chooseItem(item.submenu, title)) {
				return YES;
			}
		} else if ([item.title isEqualToString:title]) {
			[menu performActionForItemAtIndex:i];
			return YES;
		}
	}
	return NO;
}

int driveMenu(const char *title) {
	__block BOOL chosen = NO;
	NSString *wanted = [NSString stringWithUTF8String:title];
	onMain(^{
		chosen = chooseItem(NSApp.mainMenu, wanted);
	});
	return chosen;
}

static NSMenuItem *findItem(NSMenu *menu, NSString *title) {
	for (NSMenuItem *item in menu.itemArray) {
		if (item.submenu) {
			NSMenuItem *found = findItem(item.submenu, title);
			if (found) {
				return found;
			}
		} else if ([item.title isEqualToString:title]) {
			return item;
		}
	}
	return nil;
}

char *driveMenuKey(const char *title) {
	__block char *out = NULL;
	NSString *wanted = [NSString stringWithUTF8String:title];
	onMain(^{
		NSMenuItem *item = findItem(NSApp.mainMenu, wanted);
		if (!item) {
			out = strdup("no such item");
			return;
		}
		// The key as the app names it: macOS may show another one that is
		// easier to type on the keyboard in use.
		BOOL localized = NO;
		if (@available(macOS 12.0, *)) {
			localized = item.allowsAutomaticKeyEquivalentLocalization;
			item.allowsAutomaticKeyEquivalentLocalization = NO;
		}
		NSEventModifierFlags flags = item.keyEquivalentModifierMask;
		NSMutableArray *names = [NSMutableArray array];
		if (flags & NSEventModifierFlagControl) [names addObject:@"ctrl"];
		if (flags & NSEventModifierFlagOption) [names addObject:@"alt"];
		if (flags & NSEventModifierFlagShift) [names addObject:@"shift"];
		if (flags & NSEventModifierFlagCommand) [names addObject:@"cmd"];
		out = strdup([NSString stringWithFormat:@"%@ %@", [names componentsJoinedByString:@"+"], item.keyEquivalent].UTF8String);
		if (@available(macOS 12.0, *)) {
			item.allowsAutomaticKeyEquivalentLocalization = localized;
		}
	});
	return out;
}

char *drivePids(void *win) {
	__block char *out = NULL;
	onMain(^{
		NSWindow *window = (NSWindow *)win;
		WKWebView *web = findWebView(window.contentView);
		int content = callPid(web, @"_webProcessIdentifier");
		int gpu = callPid(web.configuration.processPool, @"_gpuProcessIdentifier");
		if (gpu <= 0) {
			gpu = callPid(web, @"_gpuProcessIdentifier");
		}
		int network = callPid(web.configuration.websiteDataStore, @"_networkProcessIdentifier");
		out = strdup([NSString stringWithFormat:@"WebContent=%d GPU=%d Networking=%d", content, gpu, network].UTF8String);
	});
	return out;
}

int driveResponsible(int pid) {
	int (*responsible)(int) = dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
	return responsible ? responsible(pid) : -1;
}

// Window names are not read (that would need the screen recording right);
// owner, bounds and order are enough.
char *driveWindows(int pid) {
	NSMutableString *out = [NSMutableString string];
	NSArray *all = (NSArray *)CGWindowListCopyWindowInfo(kCGWindowListOptionAll, kCGNullWindowID);
	NSArray *shown = (NSArray *)CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID);
	for (NSDictionary *info in all) {
		if ([info[(id)kCGWindowOwnerPID] intValue] != pid) {
			continue;
		}
		CGRect r = CGRectZero;
		CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)info[(id)kCGWindowBounds], &r);
		if (r.size.width < 200 || r.size.height < 200) {
			continue;
		}
		BOOL onScreen = [info[(id)kCGWindowIsOnscreen] boolValue];
		// The share of a 40 by 40 grid of points that windows in front cover.
		int covered = 0;
		if (onScreen) {
			for (int i = 0; i < 40; i++) {
				for (int j = 0; j < 40; j++) {
					CGPoint p = CGPointMake(r.origin.x + (i + 0.5) * r.size.width / 40, r.origin.y + (j + 0.5) * r.size.height / 40);
					for (NSDictionary *front in shown) {
						if ([front[(id)kCGWindowNumber] isEqual:info[(id)kCGWindowNumber]]) {
							break;
						}
						if ([front[(id)kCGWindowLayer] intValue] != 0 || [front[(id)kCGWindowAlpha] doubleValue] < 0.9) {
							continue;
						}
						CGRect f = CGRectZero;
						CGRectMakeWithDictionaryRepresentation((CFDictionaryRef)front[(id)kCGWindowBounds], &f);
						if (CGRectContainsPoint(f, p)) {
							covered++;
							break;
						}
					}
				}
			}
		}
		[out appendFormat:@"[%.0fx%.0f onScreen=%d coveredByOthers=%d%%]", r.size.width, r.size.height, onScreen, covered / 16];
	}
	CFRelease((CFArrayRef)all);
	CFRelease((CFArrayRef)shown);
	return strdup(out.length ? out.UTF8String : "no window");
}
