//go:build drive

#include <stdint.h>
#include <stdlib.h>

// The window given as win is the app's NSWindow. Calls that need the main
// thread move there by themselves.

// window is the NSWindow of a handle MyGo gives.
void *driveWindow(uintptr_t handle);
// unseen clears the window, keeps AppKit from pulling it onto a screen and
// counts the drags asked of it. It comes first.
void driveUnseen(void *win);
// refuseFullScreen turns element full screen off in a web view's preferences
// and is 1 when it is off; preferences finds those of the window. Both are
// called on the thread at hand, the main one in a run.
// standInPreferences and fullScreenAllowed are for its test.
int driveRefuseFullScreen(void *preferences);
void *drivePreferences(void *win);
void *driveStandInPreferences(void);
int driveFullScreenAllowed(void *preferences);
// onAScreen is whether any part of the window lies on a screen.
int driveOnAScreen(void *win);
// watch has driveLook called, on the main thread, as soon as the window may
// have come to a screen.
void driveWatch(void *win);
// A display comes or goes: driveDisplays is called, on the main thread. Leave
// orders the window out (no when it was not ordered in), Return puts it back
// where it was, outside every screen, and says whether it is.
int driveLeave(void *win);
int driveReturn(void *win);
// observe is watch from the thread at hand, standIn an object that is no
// window, and tell posts a notice about one: what the watch is tested with.
void driveObserve(void *win);
void *driveStandIn(void);
void driveTell(void *win, const char *name);
// place orders the clear window in behind every other, outside every screen,
// which lets the page draw. It is 0 when the window could be seen: it is then
// ordered out again.
int drivePlace(void *win);
void driveHidden(void *win, int hidden);
// back orders a placed window in again where it is. It is 0 when the window
// could be seen: it is then ordered out again.
int driveBack(void *win);
// reopen tells the app's delegate what a click on the Dock icon tells it when
// no window is shown.
void driveReopen(void);
// shown is whether the window is on the window list, seen or not.
int driveShown(void *win);
// close does what the red button does.
void driveClose(void *win);
// report writes one line about the window and the app.
char *driveReport(void *win);
// eval runs body as an async function in the page; driveDone gets its value
// as JSON.
void driveEval(void *win, const char *body, int call);
void driveShot(void *win, const char *path, int call);
// layers lists the layers the web view has put on the screen, as JSON. They are
// what the screen gets: a picture of the web view (shot) is drawn afresh, so
// what is blurred on the screen is sharp in it.
char *driveLayers(void *win);
// density has the web view draw for a screen of that many pixels a point, 0 for
// the screen's own. It is 0 when the system has no such call.
int driveDensity(void *win, double density);
void driveLoad(void *win, const char *address);
void driveClick(void *win, double x, double y, int clicks);
void driveButton(void *win, double x, double y, int down, int held);
// key has the window say that it is key, or stop saying so.
void driveKey(void *win, int on);
// keyView takes the window's keyboard away and has its key view loop give it
// out again. It is 1 when the web view took it.
int driveKeyView(void *win);
// focusWeb makes the web view the window's first responder directly.
void driveFocusWeb(void *win);
// responder is the class of the window's first responder.
char *driveResponder(void *win);
void driveType(void *win, int code, int character, int modifiers);
// These send one event each 16 ms and return at once.
void drivePointer(void *win, double x1, double y1, double x2, double y2, int steps, int drag);
void driveWheel(void *win, double x, double y, int dx, int dy, int steps);
void drivePinch(void *win, double x, double y, double each, int steps);
void driveFlick(void *win, double x, double y, int dx, int dy, int steps);
// The window drags asked for since the last call.
int driveDrags(void);
// zoomGuard keeps zooming and minimising from acting, as it does at first;
// zooms is how often either was asked for since the last call.
void driveZoomGuard(int on);
int driveZooms(void);
int driveMenu(const char *title);
// menuKey returns "<modifiers> <key>" of the menu item, as "cmd r".
char *driveMenuKey(const char *title);
// pids writes the helper processes WebKit runs for the web view.
char *drivePids(void *win);
// windows writes what the window server lists for a process: bounds, whether
// on screen, and how much of each window the windows in front cover.
char *driveWindows(int pid);
int driveResponsible(int pid);
