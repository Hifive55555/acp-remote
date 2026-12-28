#include <jni.h>
extern int node_start(int, char**) __asm__("_ZN4node5StartEiPPc");
JNIEXPORT jint JNICALL Java_cn_hi55555_acpremote_MainActivity_runNode(JNIEnv* env, jclass cls, jstring filename){
    // node::Start requires a single writable buffer for argv.
    static char data[4096]="node";
    int size=(*env)->GetStringUTFLength(env,filename);
    if(size>4090)return -1;
    (*env)->GetStringUTFRegion(env,filename,0,(*env)->GetStringLength(env,filename),data+5);
    data[size+5]=0;
    char* args[]={data,data+5,0};
    return node_start(2,args);
}
